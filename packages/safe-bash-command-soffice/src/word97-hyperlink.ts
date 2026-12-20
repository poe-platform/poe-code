/** MS-DOC HFD: PIC header, hyperlink CLSID, and an absolute URL moniker. */
export function word97Hyperlink(uri: string): Uint8Array {
  if (uri.length > 8192) throw new Error("DOC hyperlink URL exceeds supported size");
  const bytes = new Uint8Array(115 + uri.length * 2), view = new DataView(bytes.buffer);
  view.setUint32(0, bytes.length, true);
  view.setUint16(4, 68, true); // PIC.cbHeader; HFDBits at offset 68 is zero.
  bytes.set([0xd0, 0xc9, 0xea, 0x79, 0xf9, 0xba, 0xce, 0x11, 0x8c, 0x82, 0, 0xaa, 0, 0x4b, 0xa9, 0x0b], 69);
  view.setUint32(85, 2, true); // Hyperlink stream version.
  view.setUint32(89, 3, true); // Has moniker, absolute target.
  bytes.set([0xe0, 0xc9, 0xea, 0x79, 0xf9, 0xba, 0xce, 0x11, 0x8c, 0x82, 0, 0xaa, 0, 0x4b, 0xa9, 0x0b], 93);
  view.setUint32(109, (uri.length + 1) * 2, true);
  for (let index = 0; index < uri.length; index++) view.setUint16(113 + index * 2, uri.charCodeAt(index), true);
  return bytes;
}
