import { FsError, toByteSource, resolveFuseParent, type FuseStat, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";

export async function publishConfiguration(fs: FuseFileSystem, path: string, bytes: Uint8Array, expected: FuseStat | null, signal: AbortSignal): Promise<void> {
  if (!fs.publish || expected !== null && expected.revision === undefined) throw new FsError("ENOTSUP", {path, message: "LLM configuration requires atomic conditional publication"});
  const parent = await resolveFuseParent(fs, path, {signal});
  let failed = false;
  try {
    const result = await fs.publish(parent.ino, parent.name, toByteSource(bytes), {expected: expected?.revision ?? null, ancestors: parent.ancestors, mode: 0o600, signal, maxBytes: bytes.byteLength});
    await fs.forget(result.ino, 1);
  } catch (error) { failed = true; throw error; }
  finally { await parent.forget().catch(error => {if (!failed) throw error;}); }
}
