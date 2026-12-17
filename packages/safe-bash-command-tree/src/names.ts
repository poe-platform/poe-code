/** Join directory components without decoding native filename bytes. */
export function joinName(parent: Uint8Array, name: Uint8Array | string): Uint8Array {
  let end = parent.length;
  while (end && parent[end - 1] === 47) end--;
  const child = typeof name === "string" ? new TextEncoder().encode(name) : name;
  const result = new Uint8Array(end + 1 + child.length);
  result.set(parent.subarray(0, end));
  result[end] = 47;
  result.set(child, end + 1);
  return result;
}

/** Valid Unicode characters and individual undecodable octets, without replacement. */
export function* nameParts(value: Uint8Array): Generator<string | number> {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (let index = 0; index < value.length;) {
    const byte = value[index]!;
    if (byte < 128) { index++; yield String.fromCharCode(byte); continue; }
    const length = byte >= 194 && byte <= 223 ? 2 : byte >= 224 && byte <= 239 ? 3 : byte >= 240 && byte <= 244 ? 4 : 0;
    if (length && index + length <= value.length) {
      try {
        const character = decoder.decode(value.subarray(index, index + length));
        index += length;
        yield character;
        continue;
      } catch { /* Escape just this octet; a following character may be valid. */ }
    }
    index++;
    yield byte;
  }
}
