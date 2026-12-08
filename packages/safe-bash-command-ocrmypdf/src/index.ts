import {readFuseFile,writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import type { OcrLimits } from '@poe-platform/tesseract';
import type { CommandDefinition } from 'safe-bash-contracts/command';
import type { VirtualShellPlugin } from 'safe-bash-contracts/plugin';
import { collectBytes, writeBytes } from 'safe-bash-contracts/io';
import { resolvePath } from 'safe-bash-contracts/path';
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
    description: 'Add searchable text to scanned PDFs using the optional Rust Tesseract engine',
    async execute(context) {
      const controller = new AbortController();
      const signal = AbortSignal.any([context.signal, controller.signal]);
      let complete!: () => void;
      const completion = new Promise<void>(resolve => { complete = resolve; });
      context.registerCleanup?.(async () => { controller.abort(); await completion; });
      try {
        signal.throwIfAborted();
        const { parseOcrmypdf, recognizePdf } = await import('@poe-platform/tesseract');
        signal.throwIfAborted();
        const request = parseOcrmypdf([...context.args]);
        if (typeof request === 'string') {
          await writeBytes(context.stdout, new TextEncoder().encode(request), signal);
          return { exitCode: 0 };
        }
        if (request.sidecar && [request.input, request.output].some(path => path && path !== "-" && resolvePath(context.cwd, path) === resolvePath(context.cwd, request.sidecar!))) throw new Error('Sidecar must differ from input and PDF output');
        const maxInputBytes = options.limits?.maxInputBytes ?? 64 * 1024 * 1024;
        const maxModelBytes = options.limits?.maxModelBytes ?? 64 * 1024 * 1024;
        const image = request.input === 'stdin' || request.input === '-'
          ? await collectBytes(context.stdin, { signal, maxBytes: maxInputBytes })
          : await readFuseFile(context.fs, resolvePath(context.cwd, request.input), { signal, maxBytes: maxInputBytes });
        const model = request.modelPath
          ? await readFuseFile(context.fs, resolvePath(context.cwd, request.modelPath), { signal, maxBytes: maxModelBytes })
          : options.models?.[request.language];
        const result = await recognizePdf(image, {
          language: request.language, skipText: request.skipText, maxPages: options.limits?.maxPages ?? 100, oversample: request.oversample, forceOcr: request.forceOcr, deskew: request.deskew, optimize: request.optimize, outputType: request.outputType,
          ...(model === undefined ? {} : { model }),
          ...(options.limits === undefined ? {} : { limits: options.limits }), signal,
        });
        const output = result.pdf;
        signal.throwIfAborted();
        if (request.output && request.outputType !== "none") {
          await writeFileOutput(context, output, bytes => writeFuseFile(context.fs, resolvePath(context.cwd, request.output!), bytes, { signal }));
        } else if (request.outputType !== "none") await writeBytes(context.stdout, output, signal);
        if (request.sidecar) {
          const text = new TextEncoder().encode(result.text);
          if (request.sidecar === '-') await writeBytes(context.stdout, text, signal);
          else await writeFileOutput(context, text, bytes => writeFuseFile(context.fs, resolvePath(context.cwd, request.sidecar!), bytes, { signal }));
        }
        return { exitCode: 0 };
      } catch (error) {
        signal.throwIfAborted();
        const message = error instanceof Error ? error.message : String(error);
        await writeBytes(context.stderr, new TextEncoder().encode(`ocrmypdf: ${message}\n`), signal);
        return { exitCode: typeof error === "object" && error !== null && "exitCode" in error && typeof error.exitCode === "number" ? error.exitCode : 1 };
      } finally { complete(); }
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
