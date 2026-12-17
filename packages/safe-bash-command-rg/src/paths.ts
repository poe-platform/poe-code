import { decodeByteText, encodeByteText } from "safe-bash-regex-engine/text/byte-text";
import { BytePath, resolveFusePath, type FuseFileSystem } from "@poe-code/safe-fs/core";
import { bytesFrom, latin1Text } from "safe-bash-byte-engine";

// Surrogateescape keeps Unix names lossless while the walker manipulates path
// separators as strings. Lone DC80..DCFF units denote invalid UTF-8 bytes;
// genuine Unicode (including surrogate pairs) retains its normal UTF-8 form.
export function pathText(bytes: Uint8Array): string {
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { return decodeByteText(latin1Text(bytes)).text; }
}

export function hasByteEscapes(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff && value.charCodeAt(i + 1) >= 0xdc00 && value.charCodeAt(i + 1) <= 0xdfff) { i++; continue; }
    if (unit >= 0xdc80 && unit <= 0xdcff) return true;
  }
  return false;
}

export function pathBytes(value: string): Uint8Array {
  return hasByteEscapes(value) ? bytesFrom(encodeByteText(value), "latin1") : bytesFrom(value);
}

export async function canonicalPath(fs: FuseFileSystem, path: string, signal: AbortSignal): Promise<string> {
  const entry = await resolveFusePath(fs, new BytePath(pathBytes(path)), { signal });
  try { return pathText(entry.canonicalPath.bytes()); }
  finally { await entry.forget(); }
}
