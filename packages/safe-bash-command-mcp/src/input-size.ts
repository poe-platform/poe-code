/** Exact UTF-8 bytes when admitted; Infinity as soon as the ceiling is exceeded. */
export function inputBytes(text: string, limit: number, checkBudget?: () => void): number {
  checkBudget?.();
  // Every UTF-16 code unit needs at least one UTF-8 byte, including replacements.
  if (text.length > limit) return Infinity;
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    if (index % 1024 <= 1) checkBudget?.();
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes++;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff &&
      text.charCodeAt(index + 1) >= 0xdc00 && text.charCodeAt(index + 1) <= 0xdfff) {
      bytes += 4;
      index++;
    } else bytes += 3;
    if (bytes > limit) return Infinity;
  }
  return bytes;
}
