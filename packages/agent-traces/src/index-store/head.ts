import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { readFuseFileStream } from "@poe-platform/safe-fs/runtime-core";

export const DEFAULT_HEAD_BYTES = 65_536;

export async function readHead(
  fs: FuseFileSystem,
  filePath: string,
  maxBytes = DEFAULT_HEAD_BYTES
): Promise<string> {
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  let head = "";
  for await (const bytes of readFuseFileStream(fs, filePath, { endExclusive: maxBytes })) {
    head += decoder.decode(bytes, { stream: true });
  }
  return head + decoder.decode();
}
