import { iterateFuseDirectory, statFusePath, linkFusePath, readFuseFile, writeFuseFile, mkdirFusePath, removeFusePath, rmdirFusePath } from '@poe-code/safe-fs/runtime-core';
import type { CommandContext, CommandDefinition, CommandResult } from 'safe-bash-contracts/command';
import { collectBytes, writeBytes } from 'safe-bash-contracts/io';
import { writeFileOutputCounted } from 'safe-bash-contracts/filesystem-output-budget';
import { defaultPythonWorkerSource } from './default-worker.js';

const encoder = new TextEncoder();
const maxSnapshotBytes = 32 * 1024 * 1024;
const maxEntries = 4096;
interface SnapshotFile { id: number; data: Uint8Array }
type Snapshot = Map<string, SnapshotFile | null>;

async function snapshot(context: CommandContext): Promise<Snapshot> {
  const files: Snapshot = new Map();
  const directories = ['/'];
  const identities = new Map<object, Map<bigint, Map<bigint, SnapshotFile>>>();
  let bytes = 0;
  for (const directory of directories) {
    for await (const entry of iterateFuseDirectory(context.fs, directory, { signal: context.signal, maxEntries })) {
      context.checkBudget?.();
      // Shell /dev streams are not regular files; stdin/stdout/stderr use the
      // invocation's bounded byte streams instead of snapshotting devices.
      if (entry.type === 'character') continue;
      const name = new TextDecoder('utf-8', { fatal: true }).decode(entry.name);
      const path = directory === '/' ? '/' + name : directory + '/' + name;
      if (files.size >= maxEntries || path.length > 4096) throw new Error('Python snapshot entry limit exceeded');
      if (entry.type === 'directory') {
        files.set(path, null);
        directories.push(path);
      } else if (entry.type === 'file') {
        const { identityDomain, dev, ino } = await statFusePath(context.fs, path, { signal: context.signal, followFinal: false });
        let inodes: Map<bigint, SnapshotFile> | undefined;
        if (identityDomain !== undefined && dev !== undefined && ino !== undefined && dev >= 0n && ino >= 0n) {
          let devices = identities.get(identityDomain);
          if (!devices) { devices = new Map(); identities.set(identityDomain, devices); }
          inodes = devices.get(dev);
          if (!inodes) { inodes = new Map(); devices.set(dev, inodes); }
          const existing = inodes.get(ino);
          if (existing) { files.set(path, existing); continue; }
        }
        let data: Uint8Array;
        try {
          data = await readFuseFile(context.fs, path, { signal: context.signal, maxBytes: maxSnapshotBytes - bytes, noFollow: true });
        } catch (error) {
          if (error instanceof Error && 'code' in error && error.code === 'EFBIG') throw new Error('Python snapshot byte limit exceeded', { cause: error });
          throw error;
        }
        bytes += data.byteLength;
        const file = { id: files.size, data };
        files.set(path, file);
        if (inodes && ino !== undefined) inodes.set(ino, file);
      } else {
        throw new Error(`Python WASI snapshot does not support ${entry.type}: ${path}`);
      }
    }
  }
  return files;
}

async function executeDefaultPython(context: CommandContext): Promise<CommandResult> {
  context.signal.throwIfAborted();
  let worker: import('node:worker_threads').Worker | undefined;
  let outputFailure: unknown;
  let pendingOutput: Promise<void> = Promise.resolve();
  let onAbort = () => {};
  try {
    const stdin = context.stdinIsDefault ? new Uint8Array() : await collectBytes(context.stdin, {
      signal: context.signal, maxBytes: Math.min(maxSnapshotBytes, context.inputBudget?.maxBytes ?? Infinity),
    });
    context.inputBudget?.check(stdin.byteLength);
    const initial = await snapshot(context);
    // Resolve trusted runtime assets only. Guest code receives no Node or JS bridge.
    const moduleName = ['node', 'module'].join(':');
    const workerName = ['node', 'worker_threads'].join(':');
    const [{ createRequire }, { Worker }] = await Promise.all([import(moduleName), import(workerName)]);
    const require = createRequire(import.meta.url);
    const control = new Int32Array(new SharedArrayBuffer(4));
    context.signal.throwIfAborted();
    worker = new Worker(defaultPythonWorkerSource, {
      eval: true, env: {}, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 128 },
      workerData: {
        shim: require.resolve('@bjorn3/browser_wasi_shim'),
        wasm: require.resolve('@antonz/python-wasi/dist/python.wasm'),
        args: [...context.args], cwd: context.cwd, env: { ...context.env }, stdin, files: initial,
        control: control.buffer, maxSnapshotBytes, maxEntries,
      },
    });
    const runningWorker = worker!;
    context.registerCleanup?.(async () => { await runningWorker.terminate(); });
    const result = await new Promise<{ exitCode: number; files: Snapshot }>((resolve, reject) => {
      onAbort = () => reject(context.signal.reason);
      context.signal.addEventListener('abort', onAbort, { once: true });
      if (context.signal.aborted) onAbort();
      runningWorker.on('error', reject);
      runningWorker.on('exit', code => reject(new Error(`Python worker exited unexpectedly (${code})`)));
      runningWorker.on('message', (message: {
        type: 'stdout' | 'stderr'; bytes: Uint8Array;
      } | { type: 'exit'; exitCode: number; files: Snapshot } | { type: 'error'; message: string }) => {
        if (context.signal.aborted) return;
        if (message.type === 'error') { reject(new Error(message.message)); return; }
        if (message.type === 'exit') { resolve(message); return; }
        pendingOutput = writeBytes(context[message.type], message.bytes, context.signal).then(() => {
          Atomics.store(control, 0, 1);
          Atomics.notify(control, 0);
        }, error => { outputFailure = error; reject(error); });
      });
    });
    context.signal.throwIfAborted();
    // Keep surviving aliases, detach replacements, and write each changed inode once.
    const retained = new Map<number, string>();
    for (const [path, before] of [...initial].reverse()) {
      const after = result.files.get(path);
      if (after === undefined || (before === null) !== (after === null) || (before && after && before.id !== after.id)) {
        if (before === null) await rmdirFusePath(context.fs, path, { signal: context.signal });
        else await removeFusePath(context.fs, path, { signal: context.signal });
      } else if (before) {
        retained.set(before.id, path);
      }
    }
    const synchronized = new Set<number>();
    for (const [path, file] of result.files) {
      if (file === null) {
        if (initial.get(path) !== null) await mkdirFusePath(context.fs, path, { signal: context.signal });
        continue;
      }
      const existing = retained.get(file.id);
      const target = existing ?? path;
      if (!synchronized.has(file.id)) {
        const before = existing === undefined ? undefined : initial.get(existing)?.data;
        const { data } = file;
        if (!before || data.byteLength !== before.byteLength || data.some((byte, index) => byte !== before[index])) {
          await writeFileOutputCounted(context, data, async () => {
            await writeFuseFile(context.fs, target, data, { signal: context.signal });
            return data.byteLength;
          });
        }
        retained.set(file.id, target);
        synchronized.add(file.id);
      }
      if (path !== target && initial.get(path)?.id !== file.id) {
        await linkFusePath(context.fs, target, path, { signal: context.signal });
      }
    }
    return { exitCode: result.exitCode };
  } catch (error) {
    context.signal.throwIfAborted();
    if (outputFailure !== undefined) throw outputFailure;
    context.checkBudget?.();
    await writeBytes(context.stderr, encoder.encode(`python3: ${error instanceof Error ? error.message : String(error)}\n`), context.signal);
    return { exitCode: 1 };
  } finally {
    context.signal.removeEventListener('abort', onAbort);
    await worker?.terminate();
    await pendingOutput;
  }
}

export const defaultPythonCommands: readonly CommandDefinition[] = /* @__PURE__ */ Object.freeze(
  ['python', 'python3'].map(name => Object.freeze<CommandDefinition>({
    name, description: 'Isolated CPython WASI interpreter', execute: executeDefaultPython,
  })),
);
