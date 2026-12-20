/** Apply a catalog URI Base using Poppler's byte-preserving link semantics. */
export function resolvePdfUri(uri: Uint8Array, base?: Uint8Array): Uint8Array {
  if (!base) return uri;
  const delimiter = uri.find(byte => byte === 0x2f || byte === 0x3a);
  if (delimiter === 0x3a) return uri;
  // Poppler appends relative targets, without URL decoding or normalization.
  const separator = base.length > 0 && base[base.length - 1] !== 0x2f && base[base.length - 1] !== 0x3f ? 1 : 0;
  const target = uri[0] === 0x2f ? uri.subarray(1) : uri;
  const resolved = new Uint8Array(base.length + separator + target.length);
  resolved.set(base);
  if (separator) resolved[base.length] = 0x2f;
  resolved.set(target, base.length + separator);
  return resolved;
}
