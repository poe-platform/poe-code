import { cosString, PdfError } from "@poe-code/pdf-ast";

export function decodeHexKey(value: string): Uint8Array {
  if (value.length % 2) throw new PdfError("E_CAPABILITY", "hex string must contain an even number of hexadecimal digits");
  const bytes = new Uint8Array(value.length / 2);
  for (let i = 0; i < value.length; i += 2) {
    const high = "0123456789abcdef".indexOf(value[i]!.toLowerCase());
    const low = "0123456789abcdef".indexOf(value[i + 1]!.toLowerCase());
    if (high < 0 || low < 0) throw new PdfError("E_CAPABILITY", "invalid hexadecimal digit");
    bytes[i / 2] = high * 16 + low;
  }
  return bytes;
}

export function encryptionPassword(value: string, mode: string, revision: number): string | Uint8Array {
  if (mode === "hex-bytes") return decodeHexKey(value);
  if (mode === "bytes") return new TextEncoder().encode(value);
  if (revision >= 5) return value;
  const bytes = cosString(value).bytes;
  if (bytes.length !== value.length) throw new PdfError("E_CAPABILITY", "password cannot be encoded in PDFDocEncoding; use 256-bit encryption or --password-mode=bytes");
  return bytes;
}
