/** Decode trusted generated font payloads without allocating an array of characters. */
export function decodeFontBytes(encoded: string): Uint8Array {
  const bytes = Uint8Array as typeof Uint8Array & {fromBase64?: (value: string) => Uint8Array};
  if (bytes.fromBase64) return bytes.fromBase64(encoded);
  const binary = atob(encoded), decoded = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) decoded[index] = binary.charCodeAt(index);
  return decoded;
}
