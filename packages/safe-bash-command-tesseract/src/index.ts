import {readFuseFile,writeFuseFile,iterateFuseDirectory} from "@poe-code/safe-fs/runtime-core";
import type { OcrLimits } from '@poe-platform/tesseract';
import type { CommandDefinition } from 'safe-bash-contracts/command';
import type { VirtualShellPlugin } from 'safe-bash-contracts/plugin';
import { collectBytes, writeBytes, withInputByteBudget } from 'safe-bash-contracts/io';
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
        const input = request.input === 'stdin' || request.input === '-'
          ? await collectBytes(context.stdin, { signal, maxBytes: maxInputBytes })
          : await readFuseFile(context.fs, resolvePath(context.cwd, request.input), { signal, maxBytes: maxInputBytes });
        checkBudget();
        const image = await readTesseractImages(input, (path, maxBytes) => {
          checkBudget();
          return readFuseFile(context.fs, resolvePath(context.cwd, path), { signal, maxBytes });
        }, maxInputBytes);
        const [primary, ...pending] = request.language.split('+');
        const model = request.modelPath
          ? await readFuseFile(context.fs, resolvePath(context.cwd, request.modelPath), { signal, maxBytes: maxModelBytes })
          : options.models?.[primary!];
        const sublanguages: Record<string, Uint8Array> = Object.create(null);
        let modelBytes = model?.length ?? 0;
        if (modelBytes > maxModelBytes) throw new Error('OCR model byte limit exceeded');
        if (model) pending.push(...modelSublanguages(model));
        if ([1, 12].includes(request.psm) && (request.tessdataDir !== undefined || Object.hasOwn(options.models ?? {}, 'osd'))) pending.push('osd');
        for (const language of pending) {
          checkBudget();
          if (language === primary || Object.hasOwn(sublanguages, language)) continue;
          if (modelBytes === maxModelBytes) throw new Error('OCR model byte limit exceeded');
          const path = request.tessdataDir === undefined ? undefined : resolvePath(context.cwd, request.tessdataDir, `${language}.traineddata`);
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
          checkBudget();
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
          checkBudget();
          const bytes = await readFuseFile(context.fs, resolvePath(context.cwd, path), { signal, maxBytes: configBytes });
          configBytes -= bytes.length;
          dictionaries[key] = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        }
        checkBudget();
        const result = await recognize(image, {
          language: request.language, config, oem: request.oem, ...dictionaries, psm: request.psm,
          ...(request.dpi === undefined ? {} : { dpi: request.dpi }),
          ...(model === undefined ? {} : { model }), sublanguages,
          ...(options.limits === undefined ? {} : { limits: options.limits }), signal,
        });
        checkBudget();
        if (result.diagnostics) await writeBytes(context.stderr, new TextEncoder().encode(result.diagnostics), signal);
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
      } finally { complete(); }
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
