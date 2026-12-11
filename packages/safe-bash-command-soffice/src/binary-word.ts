/** OLE compound documents and the pre-OLE Word 2 file information block. */
export function isBinaryWordInput(bytes: Uint8Array): boolean {
  return [
    [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1],
    [0xdb, 0xa5, 0x2d, 0x00]
  ].some(signature => signature.every((byte, index) => bytes[index] === byte));
}
