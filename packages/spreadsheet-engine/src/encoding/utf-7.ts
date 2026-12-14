/** UTF-7 shift state shared by buffered and range-backed imports. */
export function utf7Decoder(): (bytes: Uint8Array) => string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let shifted = false, started = false, bits = 0, accumulator = 0;
  let unicode = new TextDecoder("utf-16be", { fatal: true, ignoreBOM: true });
  const unit = new Uint8Array(2);
  return bytes => {
    let text = "";
    for (const byte of bytes) {
      if (byte > 127) throw new TypeError("Invalid UTF-7");
      const character = String.fromCharCode(byte);
      if (shifted) {
        const value = alphabet.indexOf(character);
        if (value >= 0) {
          started = true; accumulator = accumulator * 64 + value; bits += 6;
          if (bits >= 16) {
            bits -= 16;
            const value = Math.floor(accumulator / 2 ** bits);
            unit[0] = value >> 8; unit[1] = value & 255;
            text += unicode.decode(unit, { stream: true });
            accumulator %= 2 ** bits;
          }
          continue;
        }
        if (!started) {
          if (byte === 45) text += "+";
        } else {
          if (bits > 4 || accumulator !== 0) throw new TypeError("Invalid UTF-7");
          text += unicode.decode();
        }
        shifted = false;
        if (byte === 45) continue;
      }
      if (byte === 43) {
        shifted = true; started = false; bits = 0; accumulator = 0;
        unicode = new TextDecoder("utf-16be", { fatal: true, ignoreBOM: true });
      } else {
        // glibc's direct and optional-direct repertoire. An empty shift falls
        // through here without consuming its terminator; '+-' alone emits '+'.
        if (!(byte >= 32 && byte <= 125 && byte !== 92 || byte === 9 || byte === 10 || byte === 13))
          throw new TypeError("Invalid UTF-7");
        text += character;
      }
    }
    // An unterminated shift at EOF accepts only its complete codepoints, just
    // like g_convert's consumed-byte result. Never flush its partial UTF-16 unit.
    return text;
  };
}
