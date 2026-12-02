import type {OutputEncodeOptions} from "../ast.js";

/** Scale integer samples and pack each row independently, across input chunks. */
export function createTiffIntegerEncoder(bits: OutputEncodeOptions["tiffIntegerDepth"], little: boolean, rowSamples: number) {
  bits ??= 8;
  const depth = bits;
  let column = 0, byte = 0, used = 0;
  return (samples: Uint8Array | Uint16Array): Uint8Array => {
    if (depth === 8 && samples instanceof Uint8Array) return samples;
    const scale = (2 ** depth - 1) / (samples instanceof Uint16Array ? 65535 : 255);
    if (depth < 8) {
      const output = new Uint8Array(Math.ceil(samples.length * depth / 8) + Math.ceil(samples.length / rowSamples));
      let at = 0;
      for (const sample of samples) {
        byte |= Math.round(sample * scale) << (8 - used - depth);
        used += depth;
        column++;
        if (used === 8 || column === rowSamples) {
          output[at++] = byte;
          byte = 0; used = 0;
        }
        if (column === rowSamples) column = 0;
      }
      return output.subarray(0, at);
    }
    const output = new Uint8Array(samples.length * depth / 8), view = new DataView(output.buffer);
    for (let i = 0; i < samples.length; i++) {
      const value = Math.round(samples[i]! * scale);
      if (depth === 8) output[i] = value;
      else if (depth === 16) view.setUint16(i * 2, value, little);
      else view.setUint32(i * 4, value, little);
    }
    return output;
  };
}
