import { calcFontData, calcFontCharacters } from "./calc-font-data.js";
import { calcSerifFontData } from "./calc-serif-font-data.js";
import { calcMonoFontData } from "./calc-mono-font-data.js";
import { docxCaladeaFontData } from "./docx-caladea-font-data.js";
import { docxNotoSansFontData } from "./docx-noto-sans-font-data.js";
import { docxNotoSerifFontData } from "./docx-noto-serif-font-data.js";
import { pptxCarlitoFontData } from "./pptx-carlito-font-data.js";
import { docxItalicUnicodeFontData } from "./docx-italic-unicode-font-data.js";
import { docxBoldUnicodeFontData } from "./docx-bold-unicode-font-data.js";
import { docxMonoUnicodeFontData } from "./docx-mono-unicode-font-data.js";
import { docxDejavuMonoFontData } from "./docx-dejavu-mono-font-data.js";
import { pdfaFontData } from "./pdfa-font-data.js";
import { decodePdfaCjkFont } from "./pdfa-cjk-data.js";

// Standard ESM keeps synchronous font selection portable to browsers and Workers.
export const fontTables = {
  calcFontData,
  calcFontCharacters,
  calcSerifFontData,
  calcMonoFontData,
  docxCaladeaFontData,
  docxNotoSansFontData,
  docxNotoSerifFontData,
  pptxCarlitoFontData,
  docxItalicUnicodeFontData,
  docxBoldUnicodeFontData,
  docxMonoUnicodeFontData,
  docxDejavuMonoFontData,
  pdfaFontData,
  decodePdfaCjkFont
};
