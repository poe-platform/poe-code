const HEX_PAIRS = Array.from({ length: 256 }, (_, i) => (i < 16 ? "0" : "") + i.toString(16));
export function encode(bytes: Uint8Array): string {
  const nativeBytes = bytes as Uint8Array & { toHex?: () => string };
  if (typeof nativeBytes.toHex === "function") return nativeBytes.toHex();
  const chunks: string[] = [];
  for (let i = 0; i < bytes.byteLength; i += 8192) {
    const chunk: string[] = [];
    const end = Math.min(i + 8192, bytes.byteLength);
    for (let j = i; j < end; j++) chunk.push(HEX_PAIRS[bytes[j]!]!);
    chunks.push(chunk.join(""));
  }
  return chunks.join("");
}
