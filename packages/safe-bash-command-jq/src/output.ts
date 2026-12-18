import { bytesFrom, utf8ByteLength } from "safe-bash-byte-engine";
import { JqLimitError } from "safe-bash-query-engine/limits";

export function encodeOutput(text: string, prefix: string, suffix: string, remaining: number): Uint8Array {
  const available = remaining - prefix.length - suffix.length;
  // UTF-8 uses at most three bytes per UTF-16 code unit; framing is ASCII.
  if (text.length * 3 > available && utf8ByteLength(text) > available) throw new JqLimitError("maxOutputBytes");
  return bytesFrom(`${prefix}${text}${suffix}`);
}
