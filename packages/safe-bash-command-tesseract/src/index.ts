import {readFuseFile,writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import type { OcrLimits } from '@poe-platform/tesseract';
import type { CommandDefinition } from 'safe-bash-contracts/command';
import type { VirtualShellPlugin } from 'safe-bash-contracts/plugin';
import { collectBytes, writeBytes } from 'safe-bash-contracts/io';
import { dirname, resolvePath } from 'safe-bash-contracts/path';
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
    async execute(context) {
      const controller = new AbortController();
      const signal = AbortSignal.any([context.signal, controller.signal]);
      let complete!: () => void;
      const completion = new Promise<void>(resolve => { complete = resolve; });
      context.registerCleanup?.(async () => { controller.abort(); await completion; });
      try {
        signal.throwIfAborted();
        const { parseTesseract, recognize, modelSublanguages, tesseractConfigs } = await import('@poe-platform/tesseract');
        signal.throwIfAborted();
        const request = parseTesseract([...context.args]);
        if (typeof request === 'string') {
          await writeBytes(context.stdout, new TextEncoder().encode(request), signal);
          return { exitCode: 0 };
        }
        const maxInputBytes = options.limits?.maxInputBytes ?? 64 * 1024 * 1024;
        const maxModelBytes = options.limits?.maxModelBytes ?? 64 * 1024 * 1024;
        const image = request.input === 'stdin' || request.input === '-'
          ? await collectBytes(context.stdin, { signal, maxBytes: maxInputBytes })
          : await readFuseFile(context.fs, resolvePath(context.cwd, request.input), { signal, maxBytes: maxInputBytes });
        const model = request.modelPath
          ? await readFuseFile(context.fs, resolvePath(context.cwd, request.modelPath), { signal, maxBytes: maxModelBytes })
          : options.models?.[request.language];
        const sublanguages: Record<string, Uint8Array> = Object.create(null);
        let modelBytes = model?.length ?? 0;
        if (modelBytes > maxModelBytes) throw new Error('OCR model byte limit exceeded');
        const pending = model ? modelSublanguages(model) : [];
        for (const language of pending) {
          signal.throwIfAborted();
          if (language === request.language || Object.hasOwn(sublanguages, language)) continue;
          if (modelBytes === maxModelBytes) throw new Error('OCR model byte limit exceeded');
          const path = request.modelPath && resolvePath(dirname(resolvePath(context.cwd, request.modelPath)), `${language}.traineddata`);
          const data = path ? await readFuseFile(context.fs, path, { signal, maxBytes: maxModelBytes - modelBytes }) : options.models?.[language];
          if (!data) throw new Error(`Missing OCR sublanguage '${language}'`);
          modelBytes += data.length;
          if (modelBytes > maxModelBytes) throw new Error('OCR model byte limit exceeded');
          sublanguages[language] = data;
          pending.push(...modelSublanguages(data));
        }
        const config: string[] = [];
        let configBytes = 65536 - request.config.reduce((total, text) => total + new TextEncoder().encode(text).length, 0);
        if (configBytes < 0) throw new Error('OCR configuration byte limit exceeded');
        for (const file of request.configFiles) {
          const data = Object.hasOwn(tesseractConfigs, file)
            ? new TextEncoder().encode(tesseractConfigs[file])
            : await readFuseFile(context.fs, resolvePath(context.cwd, file), { signal, maxBytes: configBytes });
          configBytes -= data.length;
          if (configBytes < 0) throw new Error('OCR configuration byte limit exceeded');
          config.push(new TextDecoder('utf-8', { fatal: true }).decode(data));
        }
        config.push(...request.config);
        const dictionaries: { userWords?: string; userPatterns?: string } = {};
        for (const key of ['userWords', 'userPatterns'] as const) {
          const path = request[key];
          if (path === undefined) continue;
          const bytes = await readFuseFile(context.fs, resolvePath(context.cwd, path), { signal, maxBytes: configBytes });
          configBytes -= bytes.length;
          dictionaries[key] = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        }
        const result = await recognize(image, {
          language: request.language, config, oem: request.oem, ...dictionaries, psm: request.psm, dpi: request.dpi,
          ...(model === undefined ? {} : { model, sublanguages }),
          ...(options.limits === undefined ? {} : { limits: options.limits }), signal,
        });
        signal.throwIfAborted();
        for (const artifact of result.artifacts) {
          if (!['stdout', '-'].includes(request.outputBase) || artifact.extension === 'processed.tif') {
            const path = resolvePath(context.cwd, `${request.outputBase}.${artifact.extension}`);
            await writeFileOutput(context, artifact.data, bytes => writeFuseFile(context.fs, path, bytes, { signal }));
          } else await writeBytes(context.stdout, artifact.data, signal);
        }
        return { exitCode: 0 };
      } catch (error) {
        signal.throwIfAborted();
        const message = error instanceof Error ? error.message : String(error);
        await writeBytes(context.stderr, new TextEncoder().encode(`tesseract: ${message}\n`), signal);
        return { exitCode: 1 };
      } finally { complete(); }
    },
  };
}

export function createTesseractCommands(options: TesseractCommandsOptions = {}): readonly CommandDefinition[] {
  return [createTesseractCommand(options)];
}

export function tesseractCommands(options: TesseractCommandsOptions = {}): VirtualShellPlugin {
  const command = createTesseractCommand(options);
  return { name: 'tesseract', setup(host) { host.commands.register(command, { replace: options.replace ?? false }); } };
}
