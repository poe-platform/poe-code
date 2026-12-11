import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
export interface HookRuntimeOptions {
  fs: FuseFileSystem;
  signal?: AbortSignal;
}
const pending = new WeakMap<FuseFileSystem, Promise<unknown>>();
export async function exclusiveHooks<T>(
  runtime: HookRuntimeOptions,
  action: () => Promise<T>
): Promise<T> {
  const result = (pending.get(runtime.fs) ?? Promise.resolve()).then(action);
  pending.set(
    runtime.fs,
    result.catch(() => undefined)
  );
  return result;
}
