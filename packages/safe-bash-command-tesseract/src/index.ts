import {readFuseFileStream,writeFuseFile,iterateFuseDirectory} from "@poe-code/safe-fs/runtime-core";
import type { OcrLimits } from '@poe-platform/tesseract';
import type { CommandDefinition } from 'safe-bash-contracts/command';
import type { VirtualShellPlugin } from 'safe-bash-contracts/plugin';
import { readBytes, writeBytes, withInputByteBudget } from 'safe-bash-contracts/io';
import { resolvePath } from 'safe-bash-contracts/path';
import { writeFileOutput } from 'safe-bash-contracts/filesystem-output-budget';

export type TesseractLimits = Required<OcrLimits>;
export interface TesseractCommandsOptions {
  readonly limits?: Partial<TesseractLimits>;
  readonly models?: Readonly<Record<string, Uint8Array>>;
  readonly replace?: boolean;
}

export function createTesseractCommand(options: TesseractCommandsOptions = {}): CommandDefinition {
  for (const [name, value] of Object.entries(options.limits ?? {})) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError(`Invalid Tesseract limit: ${name}`);
  }
  return {
    name: 'tesseract',
    description: 'Recognize image text and layout using the optional Rust Tesseract engine',
    execute: withInputByteBudget(async context => {
      const controller = new AbortController();
      const signal = AbortSignal.any([context.signal, controller.signal]);
      let complete!: () => void;
      const completion = new Promise<void>(resolve => { complete = resolve; });
      context.registerCleanup?.(async () => { controller.abort(); await completion; });
      let budgetFailed = false;
      const checkBudget = () => {
        signal.throwIfAborted();
        try { context.checkBudget?.(); }
        catch (error) { budgetFailed = true; throw error; }
      };
      const reservations = new Set<() => void>();
      function retain(bytes: number) {
        let release: (() => void) | undefined;
        try { release = context.memoryBudget?.reserve(bytes); }
        catch (error) { budgetFailed = true; throw error; }
        if (release) reservations.add(release);
        return () => { if (release && reservations.delete(release)) release(); };
      }
      async function readInput(path: string, maxBytes: number, stdin = false) {
        checkBudget();
        // Admit both the filesystem read window and its owned stream copy,
        // including the EOF probe, before asking the backend for bytes.
        const chunkSize = Math.min(65536, maxBytes + 1);
        const releaseRead = stdin ? undefined : retain(2 * chunkSize);
        let buffer = new Uint8Array(0), size = 0;
        let releaseBuffer: (() => void) | undefined;
        try {
          const source = stdin ? context.stdin : readFuseFileStream(context.fs, resolvePath(context.cwd, path), { signal, maxBytes, chunkSize });
          for await (const chunk of readBytes(source, signal)) {
            checkBudget();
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
      try {
        checkBudget();
        const { parseTesseract, recognize, readTesseractImages, modelSublanguages, tesseractConfigs } = await import('@poe-platform/tesseract');
        checkBudget();
        const request = parseTesseract(context.env.TESSDATA_PREFIX
          ? ['--tessdata-dir', context.env.TESSDATA_PREFIX, ...context.args]
          : [...context.args]);
        if (typeof request === 'string') {
          const output = new TextEncoder().encode(request);
          if (output.length > (options.limits?.maxOutputBytes ?? 16 * 1024 * 1024)) throw new Error('OCR output byte limit exceeded');
          checkBudget();
          await writeBytes(context.stdout, output, signal);
          return { exitCode: 0 };
        }
        if ('listLanguages' in request) {
          const languages = new Set<string>(request.tessdataDir === undefined ? ['eng', 'osd', ...Object.keys(options.models ?? {})] : []);
          let remaining = options.limits?.maxOutputBytes ?? 16 * 1024 * 1024;
          const deadline = Date.now() + (options.limits?.timeoutMs ?? 30000);
          if (request.tessdataDir !== undefined) {
            const root = resolvePath(context.cwd, request.tessdataDir);
            const pending = [''];
            for (const prefix of pending) {
              for await (const entry of iterateFuseDirectory(context.fs, resolvePath(root, prefix), { signal, maxEntries: remaining })) {
                checkBudget();
                if (Date.now() >= deadline) throw new Error('OCR language discovery exceeded its deadline');
                const name = prefix + new TextDecoder('utf-8', { fatal: true }).decode(entry.name);
                remaining -= new TextEncoder().encode(name).length + 1;
                if (remaining < 0) throw new Error('OCR language listing byte limit exceeded');
                if (entry.type === 'directory') pending.push(`${name}/`);
                else if (entry.type === 'file' && name.endsWith('.traineddata')) languages.add(name.slice(0, -12));
              }
            }
          }
          const output = new TextEncoder().encode(`List of available languages (${languages.size}):\n${[...languages].sort().map(name => `${name}\n`).join('')}`);
          if (output.length > (options.limits?.maxOutputBytes ?? 16 * 1024 * 1024)) throw new Error('OCR output byte limit exceeded');
          checkBudget();
          await writeBytes(context.stdout, output, signal);
          return { exitCode: 0 };
        }
        const maxInputBytes = options.limits?.maxInputBytes ?? 64 * 1024 * 1024;
        const maxModelBytes = options.limits?.maxModelBytes ?? 64 * 1024 * 1024;
        const maxOutputBytes = options.limits?.maxOutputBytes ?? 16 * 1024 * 1024;
        let progressBytes = 0, page = 0;
        const input = await readInput(request.input, maxInputBytes, request.input === 'stdin' || request.input === '-');
        // Keep UTF-16 list filenames admitted through recognition.
        const releaseNames = retain(2 * input.length);
        const inputNames: string[] = [];
        const image = await readTesseractImages(input, async (path, maxBytes) => {
          inputNames.push(path);
          const bytes = await readInput(path, maxBytes);
          checkBudget();
          const progress = `Page ${page++} : ${path}\n`;
          const size = Buffer.byteLength(progress);
          if (size >= maxOutputBytes - progressBytes) throw new Error('OCR output byte limit exceeded');
          const releaseProgress = retain(2 * progress.length + size);
          try {
            await writeBytes(context.stderr, new TextEncoder().encode(progress), signal);
            progressBytes += size;
          } finally { releaseProgress(); }
          return bytes;
        }, maxInputBytes);
        if (inputNames.length === 0) releaseNames();
        const [primary, ...pending] = request.language.split('+');
        const model = request.modelPath
          ? await readInput(request.modelPath, maxModelBytes)
          : options.models?.[primary!];
        const sublanguages: Record<string, Uint8Array> = Object.create(null);
        let modelBytes = model?.length ?? 0;
        if (modelBytes > maxModelBytes) throw new Error('OCR model byte limit exceeded');
        if (model && !request.modelPath) retain(model.buffer.byteLength);
        if (model) pending.push(...modelSublanguages(model));
        if ([1, 12].includes(request.psm) && (request.tessdataDir !== undefined || Object.hasOwn(options.models ?? {}, 'osd'))) pending.push('osd');
        for (const language of pending) {
          checkBudget();
          if (language === primary || Object.hasOwn(sublanguages, language)) continue;
          if (modelBytes === maxModelBytes) throw new Error('OCR model byte limit exceeded');
          const path = request.tessdataDir === undefined ? undefined : resolvePath(context.cwd, request.tessdataDir, `${language}.traineddata`);
          const data = path ? await readInput(path, maxModelBytes - modelBytes) : options.models?.[language];
          if (data === undefined && !path && (language === 'eng' || language === 'osd')) continue;
          if (!data) throw new Error(`Missing OCR sublanguage '${language}'`);
          modelBytes += data.length;
          if (modelBytes > maxModelBytes) throw new Error('OCR model byte limit exceeded');
          if (!path) retain(data.buffer.byteLength);
          sublanguages[language] = data;
          pending.push(...modelSublanguages(data));
        }
        const config: string[] = [];
        let configBytes = 65536 - request.config.reduce((total, text) => total + Buffer.byteLength(text), 0);
        if (configBytes < 0) throw new Error('OCR configuration byte limit exceeded');
        for (const file of request.configFiles) {
          checkBudget();
          if (Object.hasOwn(tesseractConfigs, file)) {
            const text = tesseractConfigs[file]!;
            configBytes -= Buffer.byteLength(text);
            if (configBytes < 0) throw new Error('OCR configuration byte limit exceeded');
            config.push(text);
            continue;
          }
          const data = await readInput(file, configBytes);
          configBytes -= data.length;
          if (configBytes < 0) throw new Error('OCR configuration byte limit exceeded');
          retain(2 * data.length);
          config.push(new TextDecoder('utf-8', { fatal: true }).decode(data));
        }
        config.push(...request.config);
        const dictionaries: { userWords?: string; userPatterns?: string } = {};
        for (const key of ['userWords', 'userPatterns'] as const) {
          const path = request[key];
          if (path === undefined) continue;
          checkBudget();
          const bytes = await readInput(path, configBytes);
          configBytes -= bytes.length;
          retain(2 * bytes.length);
          dictionaries[key] = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        }
        checkBudget();
        // The engine bounds all returned UTF-8 strings and artifacts together.
        // Admit their JS handoff before recognition, allowing two bytes per
        // UTF-16 code unit. Native decoder/model storage keeps its own limits;
        // this reservation is not a bound on native process memory.
        retain(2 * maxOutputBytes);
        const result = await recognize(image, {
          inputName: request.input,
          inputNames,
          language: request.language, config, oem: request.oem, ...dictionaries, psm: request.psm,
          ...(request.dpi === undefined ? {} : { dpi: request.dpi }),
          ...(model === undefined ? {} : { model }), sublanguages,
          limits: { ...options.limits, maxOutputBytes: maxOutputBytes - progressBytes }, signal,
        });
        releaseNames();
        checkBudget();
        if (result.diagnostics) {
          retain(Buffer.byteLength(result.diagnostics));
          await writeBytes(context.stderr, new TextEncoder().encode(result.diagnostics), signal);
        }
        for (const artifact of result.artifacts) {
          checkBudget();
          if (!['stdout', '-'].includes(request.outputBase) || artifact.extension === 'processed.tif') {
            const path = resolvePath(context.cwd, `${request.outputBase}.${artifact.extension}`);
            await writeFileOutput(context, artifact.data, bytes => writeFuseFile(context.fs, path, bytes, { signal }));
          } else await writeBytes(context.stdout, artifact.data, signal);
        }
        return { exitCode: 0 };
      } catch (error) {
        if (budgetFailed) throw error;
        checkBudget();
        const message = error instanceof Error ? error.message : String(error);
        await writeBytes(context.stderr, new TextEncoder().encode(`tesseract: ${message}\n`), signal);
        return { exitCode: 1 };
      } finally {
        try { for (const release of reservations) release(); }
        finally { reservations.clear(); complete(); }
      }
    }),
  };
}

export function createTesseractCommands(options: TesseractCommandsOptions = {}): readonly CommandDefinition[] {
  return [createTesseractCommand(options)];
}

export function tesseractCommands(options: TesseractCommandsOptions = {}): VirtualShellPlugin {
  const command = createTesseractCommand(options);
  return { name: 'tesseract', setup(host) { host.commands.register(command, { replace: options.replace ?? false }); } };
}
