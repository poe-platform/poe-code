import {readFuseFileStream,writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import type { OcrLimits } from '@poe-platform/tesseract';
import type { CommandDefinition } from 'safe-bash-contracts/command';
import type { VirtualShellPlugin } from 'safe-bash-contracts/plugin';
import { readBytes, writeBytes } from 'safe-bash-contracts/io';
import { dirname, resolvePath } from 'safe-bash-contracts/path';
import { writeFileOutput } from 'safe-bash-contracts/filesystem-output-budget';

export type OcrmypdfLimits = Required<OcrLimits> & { maxPages: number };
export interface OcrmypdfCommandsOptions {
  readonly limits?: Partial<OcrmypdfLimits>;
  readonly models?: Readonly<Record<string, Uint8Array>>;
  readonly replace?: boolean;
}

export function createOcrmypdfCommand(options: OcrmypdfCommandsOptions = {}): CommandDefinition {
  for (const [name, value] of Object.entries(options.limits ?? {})) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError(`Invalid Ocrmypdf limit: ${name}`);
  }
  return {
    name: 'ocrmypdf',
    description: 'Add searchable text to scanned PDFs and PNG/JPEG images using the optional Rust Tesseract engine',
    async execute(context) {
      const controller = new AbortController();
      const signal = AbortSignal.any([context.signal, controller.signal]);
      let complete!: () => void;
      const completion = new Promise<void>(resolve => { complete = resolve; });
      context.registerCleanup?.(async () => { controller.abort(); await completion; });
      const reservations = new Set<() => void>();
      function retain(bytes: number) {
        const release = context.memoryBudget?.reserve(bytes);
        if (release) reservations.add(release);
        return () => { if (release && reservations.delete(release)) release(); };
      }
      async function readInput(path: string, maxBytes: number, stdin = false) {
        // File streaming allocates a backend chunk and its owned copy. Admit
        // both before requesting the next chunk, including the EOF probe.
        const chunkSize = Math.min(65536, maxBytes + 1);
        const releaseRead = stdin ? undefined : retain(2 * chunkSize);
        let buffer = new Uint8Array(0), size = 0;
        let releaseBuffer: (() => void) | undefined;
        try {
          const source = stdin ? context.stdin : readFuseFileStream(context.fs, resolvePath(context.cwd, path), { signal, maxBytes, chunkSize });
          for await (const chunk of readBytes(source, signal)) {
            if (chunk.length > maxBytes - size) throw new Error('OCR input byte limit exceeded');
            const releaseChunk = stdin ? retain(chunk.buffer.byteLength) : undefined;
            try {
              const nextSize = size + chunk.length;
              if (nextSize > buffer.length) {
                const capacity = Math.min(maxBytes, Math.max(nextSize, buffer.length * 2));
                const releaseNext = retain(capacity);
                const next = new Uint8Array(capacity);
                next.set(buffer.subarray(0, size));
                buffer = next;
                releaseBuffer?.();
                releaseBuffer = releaseNext;
              }
              buffer.set(chunk, size);
              size = nextSize;
            } finally { releaseChunk?.(); }
          }
          return buffer.subarray(0, size);
        } finally { releaseRead?.(); }
      }
      let missingFileExitCode = 2;
      try {
        signal.throwIfAborted();
        const { parseOcrmypdf, recognizePdf, modelSublanguages } = await import('@poe-platform/tesseract');
        signal.throwIfAborted();
        const request = parseOcrmypdf([...context.args]);
        if (typeof request === 'string') {
          await writeBytes(context.stdout, new TextEncoder().encode(request), signal);
          return { exitCode: 0 };
        }
        if (request.sidecar && [request.input, request.output].some(path => path && path !== "-" && resolvePath(context.cwd, path) === resolvePath(context.cwd, request.sidecar!))) throw Object.assign(new Error('Sidecar must differ from input and PDF output'), { exitCode: 1 });
        const maxInputBytes = options.limits?.maxInputBytes ?? 64 * 1024 * 1024;
        const maxModelBytes = options.limits?.maxModelBytes ?? 64 * 1024 * 1024;
        const image = await readInput(request.input, maxInputBytes, request.input === 'stdin' || request.input === '-');
        missingFileExitCode = 3;
        const [primary, ...pending] = request.language.split('+');
        const model = request.modelPath
          ? await readInput(request.modelPath, maxModelBytes)
          : options.models?.[primary!];
        if (model && model.length > maxModelBytes) throw new Error('OCR model byte limit exceeded');
        if (model && !request.modelPath) retain(model.buffer.byteLength);
        const sublanguages: Record<string, Uint8Array> = Object.create(null);
        let modelBytes = model?.length ?? 0;
        if (model) pending.push(...modelSublanguages(model));
        for (const language of pending) {
          signal.throwIfAborted();
          if (language === primary || Object.hasOwn(sublanguages, language)) continue;
          if (modelBytes === maxModelBytes) throw new Error('OCR model byte limit exceeded');
          const path = request.modelPath && resolvePath(dirname(resolvePath(context.cwd, request.modelPath)), `${language}.traineddata`);
          const data = path ? await readInput(path, maxModelBytes - modelBytes) : options.models?.[language];
          if (data === undefined && !path && (language === 'eng' || language === 'osd')) continue;
          if (!data) throw Object.assign(new Error(`Missing OCR sublanguage '${language}'`), { exitCode: 3 });
          modelBytes += data.length;
          if (modelBytes > maxModelBytes) throw new Error('OCR model byte limit exceeded');
          if (!path) retain(data.buffer.byteLength);
          sublanguages[language] = data;
          pending.push(...modelSublanguages(data));
        }
        // The bridge copies input/model into Rust; PDF processing stages a
        // second input copy. Reserve before crossing that allocation boundary.
        const releaseBridge = retain(2 * image.length + modelBytes);
        // Native serialization is bounded by maxOutputBytes. Admit its growth
        // and the Rust-to-JS PDF/text handoff before producing the full result.
        // This is cooperative buffer accounting, not a native RSS estimate.
        const maxOutputBytes = options.limits?.maxOutputBytes ?? 16 * 1024 * 1024;
        retain(4 * maxOutputBytes);
        const config: string[] = [];
        let configBytes = 65536;
        missingFileExitCode = 9;
        for (const path of request.configFiles) {
          const bytes = await readInput(path, configBytes);
          configBytes -= bytes.length;
          // Retain the UTF-16 string and its native UTF-8 copy.
          retain(3 * bytes.length);
          try { config.push(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
          catch (error) { throw Object.assign(error as Error, { exitCode: 9 }); }
        }
        const result = await recognizePdf(image, {
          ...request, config, maxPages: options.limits?.maxPages ?? 100,
          ...(model === undefined ? {} : { model }), sublanguages,
          limits: { ...options.limits, maxOutputBytes }, signal,
        });
        if (request.verbose > 0) await writeBytes(context.stderr, new TextEncoder().encode(`ocrmypdf: processed ${result.pages} page(s) with the serial sandwich renderer\n`), signal);
        releaseBridge();
        const output = result.pdf;
        signal.throwIfAborted();
        let text: Uint8Array | undefined;
        if (request.sidecar) {
          retain(Buffer.byteLength(result.text));
          text = new TextEncoder().encode(result.text);
        }
        missingFileExitCode = 5;
        // Finish admission and sidecar encoding before publishing either file.
        if (request.output && request.outputType !== "none") {
          await writeFileOutput(context, output, bytes => writeFuseFile(context.fs, resolvePath(context.cwd, request.output!), bytes, { signal }));
        } else if (request.outputType !== "none") await writeBytes(context.stdout, output, signal);
        if (request.sidecar && text) {
          if (request.sidecar === '-') await writeBytes(context.stdout, text, signal);
          else await writeFileOutput(context, text, bytes => writeFuseFile(context.fs, resolvePath(context.cwd, request.sidecar!), bytes, { signal }));
        }
        return { exitCode: 0 };
      } catch (error) {
        signal.throwIfAborted();
        const message = error instanceof Error ? error.message : String(error);
        await writeBytes(context.stderr, new TextEncoder().encode(`ocrmypdf: ${message}\n`), signal);
        let exitCode = 15;
        if (typeof error === 'object' && error !== null) {
          if ('exitCode' in error && typeof error.exitCode === 'number') exitCode = error.exitCode;
          else if ('code' in error) {
            if (error.code === 'ENOENT') exitCode = missingFileExitCode;
            else if (typeof error.code === 'string' && ['EACCES', 'EPERM', 'EISDIR', 'ENOTDIR', 'EROFS', 'ENOSPC', 'EIO', 'ELOOP', 'EMFILE', 'ENFILE'].includes(error.code)) exitCode = 5;
          }
        }
        return { exitCode };
      } finally {
        try { for (const release of reservations) release(); }
        finally { reservations.clear(); complete(); }
      }
    },
  };
}

export function createOcrmypdfCommands(options: OcrmypdfCommandsOptions = {}): readonly CommandDefinition[] {
  return [createOcrmypdfCommand(options)];
}

export function ocrmypdfCommands(options: OcrmypdfCommandsOptions = {}): VirtualShellPlugin {
  const command = createOcrmypdfCommand(options);
  return { name: 'ocrmypdf', setup(host) { host.commands.register(command, { replace: options.replace ?? false }); } };
}
