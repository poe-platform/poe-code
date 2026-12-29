import { BytePath, createMemoryFuseFileSystem, createMountFuseFileSystem, createOverlayFuseFileSystem, iterateFuseDirectory, mkdirFusePath, readFuseFileStream, resolveFusePath, resolveFusePublicationTarget, rootFuseFileSystem } from '@poe-code/safe-fs/core';
import { FsError } from '@poe-code/safe-fs/contracts';
import type { CommandContext } from 'safe-bash-contracts';
import { runMediaWasm, type MediaWasmLimits, type MediaWasmRuntime } from 'safe-bash-media-wasm';

export async function runMagickFiles(context: CommandContext, runtime: MediaWasmRuntime, limits: MediaWasmLimits) {
  const release = context.memoryBudget?.reserve(65536);
  let budgetFailure: { reason: unknown } | undefined;
  const upper = createMemoryFuseFileSystem({ maxFileBytes: limits.maxFileBytes }, context.memoryBudget && {
    reserve(bytes) {
      try { return context.memoryBudget!.reserve(bytes); }
      catch (reason) { budgetFailure = { reason }; throw reason; }
    },
  });
  const overlay = createOverlayFuseFileSystem({ lower: context.fs, upper });
  try {
    // Exclusive scratch creation cannot be guarded against a remote lower layer.
    // A private mount shares allocation admission without entering that overlay.
    const scratchPath = '/.magick-' + crypto.randomUUID();
    await mkdirFusePath(upper, scratchPath, { signal: context.signal });
    const scratch = await resolveFusePath(upper, scratchPath, { signal: context.signal });
    const fs = createMountFuseFileSystem([
      { path: '/', core: overlay, readOnly: false },
      { path: scratchPath, core: rootFuseFileSystem(upper, scratch), readOnly: false },
    ]);
    // Delegate scratch links cannot cross authority layers; ImageMagick copies.
    delete fs.symlink;
    try {
      const result = await runMediaWasm({ ...context, fs,
        ...(context.memoryBudget ? { checkBudget() {
          if (budgetFailure) throw budgetFailure.reason;
          context.checkBudget?.();
        } } : {}),
        env: { ...context.env, MAGICK_TEMPORARY_PATH: scratchPath } }, runtime, limits);
      if (result.exitCode !== 0) return result;
      // Only surviving writes are copied up. Scratch files removed by ImageMagick
      // have already disappeared; failed invocations discard the entire upper layer.
      const directories = [new Uint8Array()];
      let entries = 0;
      while (directories.length) {
        const parent = directories.pop()!;
        for await (const entry of iterateFuseDirectory(upper, new BytePath(parent.length ? parent : Uint8Array.of(47)), { signal: context.signal })) {
          context.checkBudget?.();
          if (++entries > limits.maxOperations) throw new Error('Media operation limit exceeded');
          if (parent.length === 0 && new TextDecoder().decode(entry.name) === scratchPath.slice(1)) continue;
          const bytes = new Uint8Array(parent.length + 1 + entry.name.length);
          bytes.set(parent); bytes[parent.length] = 47; bytes.set(entry.name, parent.length + 1);
          if (entry.type === 'directory') { directories.push(bytes); continue; }
          if (entry.type !== 'file') continue;
          const path = new BytePath(bytes);
          const target = await resolveFusePublicationTarget(context.fs, path, { signal: context.signal });
          try {
            if (!context.fs.publish || target.entry && target.entry.attr.revision === undefined) throw new FsError('ENOTSUP');
            const source = readFuseFileStream(upper, path, { signal: context.signal, maxBytes: limits.maxFileBytes });
            try {
              await context.fs.publish(target.parent, target.name, source, {
              expected: target.entry?.attr.revision ?? null, ancestors: target.ancestors,
              preserveIdentity: target.entry !== undefined,
              ...(target.entry?.attr.mode === undefined ? {} : { mode: target.entry.attr.mode & 0o7777 }), signal: context.signal,
              });
            } finally { await source.return(undefined); }
          } finally { await target.forget(); }
        }
      }
      return result;
    } finally {
      try { await fs.destroy(); } finally { await scratch.forget(); }
    }
  } finally {
    try { await overlay.destroy(); }
    finally { try { await upper.destroy(); } finally { release?.(); } }
  }
}
