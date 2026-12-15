/** ASCII syntax chunks keep FDF text strings independent of the output transport's
 * UTF-8 encoding, without allocating a second whole-field byte buffer. */
export function* fdfString(value: string): Generator<string> {
  let unicode = false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 127 || (code < 32 && ![8, 9, 10, 12, 13].includes(code))) { unicode = true; break; }
  }
  let chunk = unicode ? "<FEFF" : "(";
  for (let i = 0; i < value.length; i++) {
    const char = value[i]!;
    chunk += unicode ? value.charCodeAt(i).toString(16).padStart(4, "0").toUpperCase()
      : char === "\\" || char === "(" || char === ")" ? `\\${char}`
      : char === "\r" ? "\\r" : char === "\n" ? "\\n" : char;
    if (chunk.length >= 4096) { yield chunk; chunk = ""; }
  }
  yield chunk + (unicode ? ">" : ")");
}
