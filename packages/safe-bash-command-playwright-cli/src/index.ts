import { mkdirFusePath, statFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "safe-bash-contracts/filesystem";
import { PlaywrightCheckpointError, createPlaywrightController, type PlaywrightControllerOptions } from './playwright/index.js';
import type { VirtualShellPlugin } from 'safe-bash-contracts/plugin';
import { dirname, resolvePath, resolveFusePath, resolveFusePublicationTarget, scopeFuseFileSystem, FsError, type FusePublicationTarget, type FuseAncestorBinding } from '@poe-code/safe-fs/runtime-core';
import { writeBytes } from 'safe-bash-contracts/io';
import { isPlaywrightResourceLimitError } from './playwright/resource-limit.js';
import { PlaywrightReportedError, serializePlaywrightResult } from './playwright/response.js';

export type PlaywrightCliOptions = PlaywrightControllerOptions & { readonly replace?: boolean };

function errorMessage(error: unknown): string {
  const messages: string[] = [];
  const seen = new Set<unknown>();
  const pending = [error];
  while (pending.length && seen.size < 32) {
    const item = pending.shift();
    if (seen.has(item)) continue;
    seen.add(item);
    const message = item instanceof Error ? item.message : String(item);
    if (!messages.includes(message)) messages.push(message);
    if (item instanceof AggregateError) pending.unshift(...item.errors.slice(0, 32 - seen.size));
  }
  return messages.join(': ');
}

/** Host-owned qualified agent subset; never installed by agentCommands. */
export function createPlaywrightCli(options: PlaywrightCliOptions = {}) {
  if (options?.replace !== undefined && typeof options.replace !== 'boolean') throw new TypeError('Invalid Playwright replacement option');
  const { replace, ...controllerOptions } = options;
  const controller = createPlaywrightController(controllerOptions);
  const plugin: VirtualShellPlugin = {
    name: 'playwright-cli',
    setup(host) {
      host.commands.register({
        name: 'playwright-cli',
        description: 'Playwright commands selected and implemented by injected client abilities',
        async execute(context) {
          const fs = scopeFuseFileSystem(context.fs, () => {}, context.signal);
          const retained = new Map<string, { target: FusePublicationTarget; ancestors: readonly FuseAncestorBinding[] }>();
          context.registerCleanup?.(() => fs.destroy());
          let failed = false;
          try {
            await controller.run({
              args: context.args,
              env: context.env,
              signal: context.signal,
              registerCleanup: context.registerCleanup,
              workspace: {
                cwd: context.cwd,
                ...(context.env.HOME ? { home: context.env.HOME } : {}),
                async mkdir(filename) { await mkdirFusePath(fs, resolvePath(context.cwd, filename), { recursive: true, signal: context.signal }); },
                async exists(filename) {
                  try { await statFusePath(fs, resolvePath(context.cwd, filename), { signal: context.signal }); return true; }
                  catch (error) { if (error && typeof error === 'object' && Reflect.get(error, 'code') === 'ENOENT') return false; throw error; }
                },
                async listFiles(directory, maxEntries) {
                  const base = resolvePath(context.cwd, directory);
                  let root;
                  try { root = await resolveFusePath(fs, base, { signal: context.signal }); }
                  catch (error) { if (error instanceof FsError && error.code === 'ENOENT') return []; throw error; }
                  const pending = ['/'];
                  const files: { filename: string; size: number; mtimeMs: number }[] = [];
                  let visited = 0;
                  while (pending.length) {
                    const path = pending.pop()!;
                    let entries;
                    try { entries = await readFuseDirectory(fs, path, { root: root.ino, signal: context.signal, maxEntries: maxEntries - visited }); }
                    catch (error) { if (error && typeof error === 'object' && Reflect.get(error, 'code') === 'ENOENT') continue; throw error; }
                    visited += entries.length;
                    if (visited > maxEntries) throw new Error('Playwright output directory entry limit exceeded');
                    for (const entry of entries) {
                      const filename = resolvePath(path, new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(entry.name));
                      if (entry.type === 'directory') pending.push(filename);
                      else if (entry.type === 'file') {
                        const target = await resolveFusePublicationTarget(fs, filename, { root: root.ino, followFinal: false, signal: context.signal });
                        const stat = target.entry?.attr;
                        if (stat?.type !== 'file') continue;
                        if (!stat.revision || stat.mtimeNs === undefined) throw new FsError('ENOTSUP');
                        if (stat.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Playwright artifact size exceeds supported range');
                        const output = resolvePath(base, filename.slice(1));
                        retained.set(output, { target, ancestors: [...root.ancestors, ...target.ancestors] });
                        files.push({ filename: output, size: Number(stat.size), mtimeMs: Number(stat.mtimeNs / 1_000_000n) });
                      }
                    }
                  }
                  return files;
                },
                async removeFile(filename) {
                  const entry = retained.get(filename);
                  if (!entry || !fs.unlink) throw new FsError('ENOTSUP');
                  await fs.unlink(entry.target.parent, entry.target.name, { expected: entry.target.entry!.attr.revision!, ancestors: entry.ancestors, signal: context.signal });
                },
              },
              readArtifact: async (filename, maxBytes) => {
                context.signal.throwIfAborted();
                const path = resolvePath(context.cwd, filename);
                const bytes = await readFuseFile(fs, path, { signal: context.signal, ...(Number.isFinite(maxBytes) ? { maxBytes } : {}) });
                if (bytes.byteLength > maxBytes) throw new Error('Artifact byte limit exceeded');
                return bytes;
              },
              writeArtifact: async (bytes, filename) => {
                context.signal.throwIfAborted();
                if (filename === undefined) await writeBytes(context.stdout, bytes, context.signal);
                else {
                  const path = resolvePath(context.cwd, filename);
                  await mkdirFusePath(fs, dirname(path), { recursive: true, signal: context.signal });
                  await writeFuseFile(fs, path, bytes, { signal: context.signal });
                }
              },
              write: text => writeBytes(context.stdout, new TextEncoder().encode(text), context.signal),
            });
            return { exitCode: 0 };
          } catch (error) {
            failed = true;
            context.signal.throwIfAborted();
            if (error instanceof PlaywrightCheckpointError) {
              await writeBytes(context.stderr, new TextEncoder().encode(`playwright-cli: ${error.message}\n`), context.signal);
              return { exitCode: 1 };
            }
            if (error instanceof PlaywrightReportedError) return { exitCode: 1 };
            let json = false;
            let raw = false;
            for (const arg of context.args) {
              if (arg === '--') break;
              if (arg === '--json') json = true;
              else if (arg === '--no-json') json = false;
              else if (arg === '--raw') raw = true;
              else if (arg === '--no-raw') raw = false;
            }
            if (!isPlaywrightResourceLimitError(error)) {
              const message = errorMessage(error);
              await writeBytes(context.stdout, new TextEncoder().encode(serializePlaywrightResult({
                isError: true,
                sections: [{ title: 'Error', content: json ? message : `Error: ${message}` }],
              }, { json, raw })), context.signal);
              return { exitCode: 1 };
            }
            await writeBytes(context.stderr, new TextEncoder().encode(`playwright-cli: ${errorMessage(error)}\n`), context.signal);
            return { exitCode: 1 };
          } finally {
            await fs.destroy().catch(error => { if (!failed) throw error; });
          }
        },
      }, { replace: replace ?? false });
    },
    dispose: controller.dispose,
  };
  return { plugin, dispose: controller.dispose, restoreSession: controller.restoreSession, renewSession: controller.renewSession, selectSessionPage: controller.selectSessionPage, bindSessionPage: controller.bindSessionPage, inspectSessions: controller.inspectSessions, inspectRecovery: controller.inspectRecovery };
}

export * from './playwright/index.js';
