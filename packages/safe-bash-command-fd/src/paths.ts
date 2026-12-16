import { BytePath } from '@poe-code/safe-fs/core';
import { decodeByteText, encodeByteText } from 'safe-bash-regex-engine/text/byte-text';

// Reuse the regex engine's surrogate escapes for malformed Unix name bytes.
// Path operations retain these escapes; only filesystem and output boundaries
// encode them back to their original bytes.
export function decodeFdPath(bytes: Uint8Array): string {
  return decodeByteText(Array.from(bytes, byte => String.fromCharCode(byte)).join('')).text;
}
export function encodeFdPath(path: string): Uint8Array {
  return Uint8Array.from(encodeByteText(path), character => character.charCodeAt(0));
}
export function fdFilesystemPath(path: string): string | BytePath {
  return Array.from(path).some(character => character.length === 1 && character.charCodeAt(0) >= 0xdc80 && character.charCodeAt(0) <= 0xdcff)
    ? new BytePath(encodeFdPath(path)) : path;
}
