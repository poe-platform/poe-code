import sharedBold from "@poe-code/document-fonts/latin/DejaVuSansMono-Bold";
import sharedItalic from "@poe-code/document-fonts/latin/DejaVuSansMono-Oblique";
import sharedBoldItalic from "@poe-code/document-fonts/latin/DejaVuSansMono-BoldOblique";

// DejaVu Sans Mono 2.37, unmodified Debian fonts-dejavu 2.37-6; see ../LICENSE.DejaVu.
import { docxMonoUnicodeFontData } from "./docx-mono-unicode-font-data.js";

export const docxDejavuMonoFontData = {
  Regular: docxMonoUnicodeFontData,
  // DejaVuSansMono-Bold.ttf SHA256: 3a3c502eeff669a231549e80df9f7c49de109bafe303170409e905d0b31a38fe
  Bold: sharedBold,
  // DejaVuSansMono-Oblique.ttf SHA256: 3d7955616e69721f7edb8e1b7a580f8fbd7d737111c6b54266ddc1d9ef13202f
  Italic: sharedItalic,
  // DejaVuSansMono-BoldOblique.ttf SHA256: a5251173370e30760e6919711dcd33e149d216ca4814eb74332bda03fcc7e834
  BoldItalic: sharedBoldItalic,
};
