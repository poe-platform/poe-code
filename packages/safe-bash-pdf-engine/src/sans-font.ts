// DejaVu Sans 2.35; Bitstream Vera license, see ../LICENSE.DejaVu.
import font from "@poe-code/document-fonts/latin/DejaVuSans-2.35";
import { decodeFont } from "@poe-code/document-fonts/decode";

export function suppliedSansFont(admit?: (bytes: number) => void) {
  admit?.(font.size);
  return {id: "DejaVuSans", bytes: decodeFont(font)};
}
