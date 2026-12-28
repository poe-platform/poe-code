declare const require: (specifier: string) => any;

// Bun defers each generated table until selected and shares it through its module cache.
export const fontTables: typeof import("./font-tables.js").fontTables = {
  get calcFontData() { return require("./calc-font-data.js").calcFontData; },
  get calcFontCharacters() { return require("./calc-font-data.js").calcFontCharacters; },
  get calcSerifFontData() { return require("./calc-serif-font-data.js").calcSerifFontData; },
  get calcMonoFontData() { return require("./calc-mono-font-data.js").calcMonoFontData; },
  get docxCaladeaFontData() { return require("./docx-caladea-font-data.js").docxCaladeaFontData; },
  get docxNotoSansFontData() { return require("./docx-noto-sans-font-data.js").docxNotoSansFontData; },
  get docxNotoSerifFontData() { return require("./docx-noto-serif-font-data.js").docxNotoSerifFontData; },
  get pptxCarlitoFontData() { return require("./pptx-carlito-font-data.js").pptxCarlitoFontData; },
  get docxItalicUnicodeFontData() { return require("./docx-italic-unicode-font-data.js").docxItalicUnicodeFontData; },
  get docxBoldUnicodeFontData() { return require("./docx-bold-unicode-font-data.js").docxBoldUnicodeFontData; },
  get docxMonoUnicodeFontData() { return require("./docx-mono-unicode-font-data.js").docxMonoUnicodeFontData; },
  get docxDejavuMonoFontData() { return require("./docx-dejavu-mono-font-data.js").docxDejavuMonoFontData; },
  get pdfaFontData() { return require("./pdfa-font-data.js").pdfaFontData; },
  get decodePdfaCjkFont() { return require("./pdfa-cjk-data.js").decodePdfaCjkFont; }
};
