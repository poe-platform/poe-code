function extendedFilename(value: string): string | undefined {
  const charsetEnd = value.indexOf("'");
  const languageEnd = value.indexOf("'", charsetEnd + 1);
  if (charsetEnd < 0 || languageEnd < 0) return;
  const charset = value.slice(0, charsetEnd).toLowerCase();
  const encoded = value.slice(languageEnd + 1);
  try {
    if (charset === "utf-8") return decodeURIComponent(encoded);
    if (charset === "iso-8859-1") {
      let decoded = "";
      for (let index = 0; index < encoded.length; index++) {
        if (encoded[index] !== "%") { decoded += encoded[index]; continue; }
        const digits = encoded.slice(index + 1, index + 3);
        if (digits.length !== 2 || [...digits].some(char => !"0123456789abcdef".includes(char.toLowerCase()))) return;
        decoded += String.fromCharCode(Number.parseInt(digits, 16));
        index += 2;
      }
      return decoded;
    }
  } catch { /* Ignore malformed extended values and retain the plain fallback. */ }
}

/** Content-Disposition parameters use quoted strings; semicolons inside them are literal. */
export function contentDispositionFilename(header: string): string | undefined {
  let filename: string | undefined, extended: string | undefined;
  let index = header.indexOf(";");
  if (index < 0) return;
  while (index < header.length) {
    index++;
    const start = index;
    while (index < header.length && header[index] !== "=" && header[index] !== ";") index++;
    if (header[index] !== "=") continue;
    const name = header.slice(start, index).trim().toLowerCase();
    index++;
    while (header[index] === " " || header[index] === "\t") index++;
    let value = "";
    if (header[index] === '"') {
      index++;
      while (index < header.length && header[index] !== '"') {
        if (header[index] === "\\") index++;
        if (index < header.length) value += header[index++];
      }
      if (header[index++] !== '"') break;
      while (header[index] === " " || header[index] === "\t") index++;
      if (index < header.length && header[index] !== ";") break;
    } else {
      const start = index;
      while (index < header.length && header[index] !== ";") index++;
      value = header.slice(start, index).trim();
    }
    if (name === "filename") filename ??= value;
    if (name === "filename*") extended ??= extendedFilename(value);
  }
  return extended ?? filename;
}
