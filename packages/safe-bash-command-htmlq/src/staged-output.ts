import { resolveFusePublicationTarget, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import type { ByteSource } from "safe-bash-contracts/io";
import { HtmlError } from "./contracts.js";

/** Publication owns unpublished bytes and checks the retained target and ancestry. */
export async function publishStagedHtmlq(
  fs: FuseFileSystem, path: string, source: ByteSource, signal: AbortSignal,
  maxBytes = Infinity
): Promise<void> {
  if (!fs.publish) throw new HtmlError("E_UNSUPPORTED", "Output requires atomic conditional VFS publication");
  const target = await resolveFusePublicationTarget(fs, path, { signal, followFinal: false });
  let failure: { error: unknown } | undefined;
  try {
    const entry = target.entry;
    if (entry && entry.attr.type !== "file")
      throw new HtmlError("E_UNSUPPORTED", "Output must be a regular VFS file");
    if (entry ? !entry.attr.revision || entry.attr.preserveIdentityPublication !== true
      : (await fs.getattr(target.parent, undefined, { signal })).atomicPublication !== true)
      throw new HtmlError("E_UNSUPPORTED", "Output requires atomic conditional VFS publication");
    const chunks = (async function* () {
      for await (const bytes of source) {
        for (let offset = 0; offset < bytes.length; offset += 16384) {
          signal.throwIfAborted();
          yield bytes.slice(offset, offset + 16384);
        }
      }
    })();
    const published = await fs.publish(target.parent, target.name, chunks, {
      expected: entry?.attr.revision ?? null,
      mode: (entry?.attr.mode ?? 0o666) & 0o7777,
      ancestors: target.ancestors, preserveIdentity: entry !== undefined,
      signal, maxBytes
    });
    await fs.forget(published.ino, 1);
  } catch (error) { failure = { error }; }
  try { await target.forget(); } catch (error) {
    if (failure) throw new AggregateError([failure.error, error], "htmlq output cleanup failed");
    throw error;
  }
  if (failure) throw failure.error;
}
