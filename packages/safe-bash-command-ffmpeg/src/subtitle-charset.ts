/** Decode subtitle packets in bounded chunks, before interpreting cue text. */
export function subtitleDecoder(charset?: string) {
  const name = charset?.toUpperCase();
  // WHATWG maps ASCII and ISO-8859-1 to Windows-1252; iconv does not.
  const ascii = name !== undefined && ["ASCII", "US-ASCII", "ANSI_X3.4-1968"].includes(name);
  const latin1 = name !== undefined && ["LATIN1", "LATIN-1", "ISO-8859-1", "ISO8859-1"].includes(name);
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(ascii || latin1 ? "utf-8" : charset, {
      fatal: charset !== undefined, ignoreBOM: true
    });
  } catch { throw new Error(`Unable to open iconv context with input character encoding "${charset}"`); }
  return function* (data: Uint8Array): Generator<string> {
    try {
      for (let offset = 0; offset < data.length; offset += 1024) {
        const chunk = data.subarray(offset, offset + 1024);
        if (ascii && chunk.some(byte => byte > 0x7f)) throw new Error("Invalid ASCII");
        yield latin1 ? String.fromCharCode(...chunk) : decoder.decode(chunk, { stream: true });
      }
      if (!latin1) yield decoder.decode();
    } finally {
      // A failed or cancelled packet must not carry partial characters into the next cue.
      try { decoder.decode(); } catch { /* Discard incomplete decoder state. */ }
    }
  };
}
