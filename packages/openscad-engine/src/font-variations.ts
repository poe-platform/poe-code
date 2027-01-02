/** Decode shared OpenType ItemVariationStore deltas inside their owning table. */
export function* variationDelta(v: DataView, store: number, outer: number, inner: number, coordinates: readonly number[], step: () => boolean): Generator<void, number> {
  if (v.getUint16(store) !== 1) throw new TypeError("unsupported font variation store");
  const count = v.getUint16(store + 6);
  if (outer >= count || store + 8 + count * 4 > v.byteLength) throw new TypeError("invalid font variation index");
  const regions = store + v.getUint32(store + 2), data = store + v.getUint32(store + 8 + outer * 4);
  const axes = v.getUint16(regions), regionCount = v.getUint16(regions + 2);
  if (axes !== coordinates.length || regions + 4 + regionCount * axes * 6 > v.byteLength) throw new TypeError("invalid font variation regions");
  const items = v.getUint16(data), words = v.getUint16(data + 2), countRegions = v.getUint16(data + 4);
  const wide = words & 0x8000 ? 4 : 2, wordCount = words & 0x7fff, rowSize = wordCount * wide + (countRegions - wordCount) * wide / 2;
  if (inner >= items || wordCount > countRegions || data + 6 + countRegions * 2 + items * rowSize > v.byteLength) throw new TypeError("invalid font variation deltas");
  let cursor = data + 6 + countRegions * 2 + inner * rowSize, result = 0;
  for (let i = 0; i < countRegions; i++) {
    if (step()) yield;
    const index = v.getUint16(data + 6 + i * 2);
    if (index >= regionCount) throw new TypeError("invalid font variation region index");
    const size = i < wordCount ? wide : wide / 2;
    const delta = size === 4 ? v.getInt32(cursor) : size === 2 ? v.getInt16(cursor) : v.getInt8(cursor);
    cursor += size;
    let scalar = 1;
    for (let axis = 0; axis < axes; axis++) {
      if (step()) yield;
      const record = regions + 4 + (index * axes + axis) * 6;
      const start = v.getInt16(record) / 16384, peak = v.getInt16(record + 2) / 16384, end = v.getInt16(record + 4) / 16384;
      const value = coordinates[axis]!;
      if (!peak || start > peak || peak > end || start < 0 && end > 0 || value === peak) continue;
      if (value <= start || value >= end) { scalar = 0; break; }
      scalar *= value < peak ? (value - start) / (peak - start) : (end - value) / (end - peak);
    }
    result += scalar * delta;
  }
  return result;
}
