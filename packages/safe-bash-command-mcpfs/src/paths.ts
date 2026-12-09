import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

export const encoder = new TextEncoder();
export const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
export function digest(bytes: Uint8Array): string { return bytesToHex(sha256(bytes)); }
export function bounded(value: string): string {
  return value.length <= 255 ? value : `~sha256-${digest(encoder.encode(value))}`;
}
export function component(value: string): string {
  if (!value) return "~empty";
  const dot = value !== "." && value !== "..";
  let encoded = "";
  for (const byte of encoder.encode(value)) encoded += byte >= 65 && byte <= 90 || byte >= 97 && byte <= 122 || byte >= 48 && byte <= 57 || byte === 95 || byte === 45 || dot && byte === 46
    ? String.fromCharCode(byte) : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  return bounded(encoded);
}
export function uriPath(uri: string): string[] {
  const colon = uri.indexOf(":");
  if (colon < 0) throw new Error("Resource URI must be absolute");
  const parts = [component(uri.slice(0, colon))];
  let rest = uri.slice(colon + 1);
  if (rest.startsWith("//")) rest = rest.slice(2); else parts.push("~opaque");
  const query = rest.indexOf("?"), fragment = rest.indexOf("#");
  const suffixAt = Math.min(rest.length, ...[query, fragment].filter(index => index >= 0));
  const segments = rest.slice(0, suffixAt).split("/");
  let length = parts.join("/").length;
  for (let index = 0; index < segments.length; index++) {
    let part = component(segments[index]);
    if (index === segments.length - 1 && suffixAt < rest.length) part = bounded(`${part}~suffix${component(rest.slice(suffixAt))}`);
    length += part.length + 1;
    if (length > 3000) return [parts[0], `~uri-${digest(encoder.encode(uri))}`];
    parts.push(part);
  }
  return parts;
}
