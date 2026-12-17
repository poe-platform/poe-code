const cp437 = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ";

export function zipLegacyName(bytes: Uint8Array): string {
  let name = "";
  for (const byte of bytes) name += byte < 128 ? String.fromCharCode(byte) : cp437[byte - 128];
  return name;
}

/** Unix names are UTF-8 when valid; legacy bytes use the archive's CP437 fallback. */
export function zipSourceName(bytes: Uint8Array): string {
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { return zipLegacyName(bytes); }
}

/** Unix Info-ZIP msname operates on bytes and uppercases ASCII only. */
export function zipDosNameBytes(name: Uint8Array): Uint8Array {
  const result: number[] = [];
  let length = 0;
  for (const byte of name) {
    if (' :"*+,;<=>?[]|'.includes(String.fromCharCode(byte))) continue;
    if (byte === 47) { result.push(byte); length = 0; }
    else if (byte === 46) {
      if (length === 0) continue;
      if (length < 9) { result.push(byte); length = 9; }
      else length = 12;
    } else if (length < 12 && length !== 8) {
      result.push(byte >= 97 && byte <= 122 ? byte - 32 : byte);
      length++;
    }
  }
  return Uint8Array.from(result);
}

export function zipDosName(name: string): string {
  return zipSourceName(zipDosNameBytes(new TextEncoder().encode(name)));
}

export function zipUnicodeEscape(name: string): string {
  let escaped = "";
  for (const character of name) {
    const point = character.codePointAt(0)!;
    escaped += point < 128 ? character : point <= 0xffff ? `#U${point.toString(16).padStart(4, "0")}` : `#L${point.toString(16).padStart(6, "0")}`;
  }
  return escaped;
}
