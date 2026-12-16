import {PublicDiagnostic} from "safe-bash-contracts/diagnostics";
import {concat} from "./openpgp.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// Canonical text signatures use CRLF without decoding or changing payload bytes.
export function canonicalText(bytes: Uint8Array, trimWhitespace = false): Uint8Array {
  const output = new Uint8Array(bytes.length * 2);
  let used = 0, start = 0;
  for (let at = 0; at <= bytes.length; at++) {
    if (at !== bytes.length && bytes[at] !== 10) continue;
    let end = at;
    if (at < bytes.length && bytes[end - 1] === 13) end--;
    if (trimWhitespace) while (end > start && (bytes[end - 1] === 32 || bytes[end - 1] === 9)) end--;
    output.set(bytes.subarray(start, end), used);
    used += end - start;
    if (at < bytes.length) { output[used++] = 13; output[used++] = 10; }
    start = at + 1;
  }
  return output.subarray(0, used);
}

export function cleartextPayload(bytes: Uint8Array): Uint8Array {
  let end = bytes.length;
  if (bytes[end - 1] === 10) {
    end--;
    if (bytes[end - 1] === 13) end--;
  }
  return canonicalText(bytes.subarray(0, end), true);
}

export function cleartextMessage(payload: Uint8Array, signature: string): Uint8Array {
  const escaped = new Uint8Array(payload.length * 3 + 1);
  let used = 0;
  for (let at = 0; at < payload.length; at++) {
    if (payload[at] === 45 && (at === 0 || payload[at - 1] === 10)) {
      escaped[used++] = 45; escaped[used++] = 32;
    }
    escaped[used++] = payload[at]!;
  }
  if (payload[payload.length - 1] !== 10) escaped[used++] = 10;
  return concat(encoder.encode("-----BEGIN PGP SIGNED MESSAGE-----\nHash: SHA256\n\n"),
    escaped.subarray(0, used), encoder.encode(signature));
}

export function readCleartext(bytes: Uint8Array): {payload: Uint8Array; signature: Uint8Array} | undefined {
  if (!decoder.decode(bytes.subarray(0, 34)).startsWith("-----BEGIN PGP SIGNED MESSAGE-----")) return undefined;
  let headers = true, start = 0;
  const payload = new Uint8Array(bytes.length);
  let used = 0, lineCount = 0;
  for (let at = 0; at < bytes.length; at++) {
    if (bytes[at] !== 10) continue;
    let line = bytes.subarray(start, bytes[at - 1] === 13 ? at - 1 : at);
    const lineStart = start;
    start = at + 1;
    if (headers) {
      if (line.length === 0) headers = false;
      else if (lineStart === 0 ? decoder.decode(line) !== "-----BEGIN PGP SIGNED MESSAGE-----" : !decoder.decode(line).startsWith("Hash: ")) throw new PublicDiagnostic("invalid cleartext signature header");
      continue;
    }
    if (decoder.decode(line) === "-----BEGIN PGP SIGNATURE-----") {
      const signature = bytes.subarray(lineStart);
      if (!decoder.decode(signature).trimEnd().endsWith("-----END PGP SIGNATURE-----")) throw new PublicDiagnostic("incomplete cleartext signature");
      return {payload: canonicalText(payload.subarray(0, used), true), signature};
    }
    if (line[0] === 45) {
      if (line[1] !== 32) throw new PublicDiagnostic("invalid cleartext dash escaping");
      line = line.subarray(2);
    }
    if (lineCount++) payload[used++] = 10;
    payload.set(line, used);
    used += line.length;
  }
  throw new PublicDiagnostic("incomplete cleartext signature");
}
