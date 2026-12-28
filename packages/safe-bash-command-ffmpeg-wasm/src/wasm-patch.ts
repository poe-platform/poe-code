/** Restore trusted build-time binary differences without changing the shared base. */
export async function restoreWasm(base: Uint8Array, compressed: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = new Uint8Array(await new Response(new Blob([compressed]).stream()
    .pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  const invalid = () => { throw new Error('Invalid Wasm patch'); };
  if (bytes.length < 12) invalid();
  const view = new DataView(bytes.buffer);
  const size = view.getUint32(0, true), controls = view.getUint32(4, true), differences = view.getUint32(8, true);
  const diffStart = 12 + controls, extraStart = diffStart + differences;
  if (controls % 12 || extraStart > bytes.length || size !== bytes.length - diffStart) invalid();
  const output = new Uint8Array(size);
  let old = 0, offset = 0, diff = diffStart, extra = extraStart;
  for (let control = 12; control < diffStart; control += 12) {
    const count = view.getInt32(control, true), literals = view.getInt32(control + 4, true), seek = view.getInt32(control + 8, true);
    if (count < 0 || literals < 0 || offset + count + literals > size
      || diff + count > extraStart || extra + literals > bytes.length) invalid();
    for (let i = 0; i < count; i++) output[offset + i] = bytes[diff + i]! + (base[old + i] ?? 0);
    offset += count;
    old += count + seek;
    diff += count;
    output.set(bytes.subarray(extra, extra + literals), offset);
    offset += literals;
    extra += literals;
  }
  if (offset !== size || diff !== extraStart || extra !== bytes.length) invalid();
  return output;
}
