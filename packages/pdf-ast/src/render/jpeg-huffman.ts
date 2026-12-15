/** JPEG Annex K: reserve an unused all-ones code and limit codes to 16 bits. */
export function optimizedHuffmanTable(frequencies: Float64Array): { counts: Uint8Array; values: Uint8Array } {
  const weights = [...frequencies, 1];
  const lengths = new Uint16Array(257), next = new Int16Array(257).fill(-1);
  while (true) {
    let first = -1, second = -1;
    for (let i = 0; i < weights.length; i++) {
      if (!weights[i]) continue;
      if (first < 0 || weights[i]! <= weights[first]!) { second = first; first = i; }
      else if (second < 0 || weights[i]! <= weights[second]!) second = i;
    }
    if (second < 0) break;
    weights[first]! += weights[second]!;
    weights[second] = 0;
    lengths[first]!++;
    while (next[first]! >= 0) { first = next[first]!; lengths[first]!++; }
    next[first] = second;
    lengths[second]!++;
    while (next[second]! >= 0) { second = next[second]!; lengths[second]!++; }
  }
  const bits = new Uint16Array(257);
  for (const length of lengths) if (length) bits[length]!++;
  for (let i = 256; i > 16; i--) while (bits[i]! > 0) {
    let j = i - 2;
    while (!bits[j]) j--;
    bits[i]! -= 2; bits[i - 1]!++; bits[j + 1]! += 2; bits[j]!--;
  }
  let last = 16;
  while (!bits[last]) last--;
  bits[last]!--; // Remove the pseudo-symbol from the longest code length.
  const values = Array.from({ length: 256 }, (_, i) => i).filter(i => lengths[i]).sort((a, b) => lengths[a]! - lengths[b]! || a - b);
  return { counts: Uint8Array.from(bits.subarray(1, 17)), values: Uint8Array.from(values) };
}
