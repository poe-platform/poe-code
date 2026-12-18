import type { CommandContext } from 'safe-bash-contracts';
const HEX_PAIRS = Array.from({ length: 256 }, (_, i) => (i < 16 ? "0" : "") + i.toString(16));
export function encode(bytes: Uint8Array, memory?: CommandContext['memoryBudget'], check?: () => void): string {
  check?.();
  const nativeBytes = bytes as Uint8Array & { toHex?: () => string };
  if (!check && typeof nativeBytes.toHex === "function") return nativeBytes.toHex();
  // Joined chunks, the final string, and at most 8192 pair references overlap.
  const release = memory?.reserve(bytes.length * 4 + Math.min(bytes.length, 8192) * 8 + Math.ceil(bytes.length / 8192) * 32);
  try {
  const chunks: string[] = [];
  for (let i = 0; i < bytes.byteLength; i += 8192) {
    check?.();
    if (typeof nativeBytes.toHex === "function") {
      chunks.push(nativeBytes.toHex.call(bytes.subarray(i, i + 8192)));
      continue;
    }
    const chunk: string[] = [];
    const end = Math.min(i + 8192, bytes.byteLength);
    for (let j = i; j < end; j++) chunk.push(HEX_PAIRS[bytes[j]!]!);
    chunks.push(chunk.join(""));
  }
  return chunks.join("");
  } finally { release?.(); }
}
