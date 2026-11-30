/** ICC matrix/TRC profiles use D50 XYZ as their profile connection space. */
export function createIccColorTransform(bytes: Uint8Array): ((components: readonly number[]) => [number, number, number]) | undefined {
  if (bytes.length < 132) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = view.getUint32(0), count = view.getUint32(128);
  if (size < 132 || size > bytes.length || view.getUint32(36) !== 0x61637370 || view.getUint32(20) !== 0x58595a20 || count > (size - 132) / 12) return;
  const space = view.getUint32(16);
  if (space !== 0x52474220 && space !== 0x47524159) return;
  const tags = new Map<number, DataView>();
  for (let index = 0; index < count; index++) {
    const at = 132 + index * 12, offset = view.getUint32(at + 4), length = view.getUint32(at + 8);
    if (offset < 132 + count * 12 || length < 8 || offset > size - length) return;
    tags.set(view.getUint32(at), new DataView(bytes.buffer, bytes.byteOffset + offset, length));
  }
  // LUT profiles need their LUT transform, not the optional matrix approximation.
  if (tags.has(0x41324230) || tags.has(0x41324231) || tags.has(0x41324232)) return;
  const curve = (signature: number): ((value: number) => number) | undefined => {
    const tag = tags.get(signature);
    if (!tag || tag.byteLength < 12) return;
    if (tag.getUint32(0) === 0x63757276) {
      const length = tag.getUint32(8);
      if (length > (tag.byteLength - 12) / 2) return;
      if (!length) return value => value;
      if (length === 1) { const gamma = tag.getUint16(12) / 256; return gamma > 0 ? value => value ** gamma : undefined; }
      return value => {
        const position = value * (length - 1), lower = Math.floor(position), upper = Math.min(lower + 1, length - 1);
        const a = tag.getUint16(12 + lower * 2), b = tag.getUint16(12 + upper * 2);
        return (a + (b - a) * (position - lower)) / 65535;
      };
    }
    if (tag.getUint32(0) !== 0x70617261) return;
    const type = tag.getUint16(8), length = [1, 3, 4, 5, 7][type];
    if (!length || tag.byteLength < 12 + length * 4) return;
    const parameters = Array.from({ length }, (_, index) => tag.getInt32(12 + index * 4) / 65536);
    const [g = 1, a = 1, b = 0, c = 0, d = 0, e = 0, f = 0] = parameters;
    if (g <= 0 || (type > 0 && a <= 0)) return;
    return value => type === 0 ? value ** g
      : type === 1 ? value >= -b / a ? (a * value + b) ** g : 0
      : type === 2 ? value >= -b / a ? (a * value + b) ** g + c : c
      : type === 3 ? value >= d ? (a * value + b) ** g : c * value
      : value >= d ? (a * value + b) ** g + e : c * value + f;
  };
  const xyz = (signature: number) => {
    const tag = tags.get(signature);
    return tag && tag.byteLength >= 20 && tag.getUint32(0) === 0x58595a20
      ? [tag.getInt32(8) / 65536, tag.getInt32(12) / 65536, tag.getInt32(16) / 65536] : undefined;
  };
  const gray = space === 0x47524159;
  const curves = gray ? [curve(0x6b545243)] : [curve(0x72545243), curve(0x67545243), curve(0x62545243)];
  const columns = gray ? [[0.9642, 1, 0.8249]] : [xyz(0x7258595a), xyz(0x6758595a), xyz(0x6258595a)];
  if (curves.some(value => !value) || columns.some(value => !value)) return;
  const encode = (linear: number) => Math.max(0, Math.min(1, linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055));
  return components => {
    let x = 0, y = 0, z = 0;
    for (let index = 0; index < curves.length; index++) {
      const linear = curves[index]!(Math.max(0, Math.min(1, components[index] ?? 0))), column = columns[index]!;
      x += column[0]! * linear; y += column[1]! * linear; z += column[2]! * linear;
    }
    // Bradford-adapted D50 XYZ to linear sRGB, followed by the sRGB transfer curve.
    return [encode(3.1338561 * x - 1.6168667 * y - 0.4906146 * z),
      encode(-0.9787684 * x + 1.9161415 * y + 0.033454 * z),
      encode(0.0719453 * x - 0.2289914 * y + 1.4052427 * z)];
  };
}
