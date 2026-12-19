/** Read the native sample layout from an already identified PNG's IHDR. */
export function pngPixelFormat(bytes: Uint8Array): string | undefined {
  const depth = bytes[24];
  switch (bytes[25]) {
    case 0: return depth === 16 ? "gray16be" : depth === 1 ? "monob" : "gray";
    case 2: return depth === 16 ? "rgb48be" : "rgb24";
    case 3: return "pal8";
    case 4: return depth === 16 ? "ya16be" : "ya8";
    case 6: return depth === 16 ? "rgba64be" : "rgba";
    default: return undefined;
  }
}
