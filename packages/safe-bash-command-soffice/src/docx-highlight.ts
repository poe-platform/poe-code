/** Direct highlights are painted separately from glyph color. */
export function docxRunHighlight(value: string | undefined): string | false {
  if (value === "none") return false;
  if (value === undefined || !Object.hasOwn(docxNoteHighlightColors, value)) throw new Error("Unsupported DOCX run highlight color");
  return docxNoteHighlightColors[value]!;
}

export const docxNoteHighlightColors: Record<string, string> = {
  black: "000000", blue: "0000ff", cyan: "00ffff", green: "00ff00", magenta: "ff00ff", red: "ff0000", yellow: "ffff00", white: "ffffff",
  darkBlue: "000080", darkCyan: "008080", darkGreen: "008000", darkMagenta: "800080", darkRed: "800000", darkYellow: "808000", darkGray: "808080", lightGray: "c0c0c0"
};

/** Word named highlight colors are backgrounds, independent of text color. */
export function docxNoteHighlight(value: string | undefined): string | undefined {
  if (value === "none") return undefined;
  if (value === undefined || !Object.hasOwn(docxNoteHighlightColors, value)) throw new Error("Unsupported DOCX note highlight color");
  return docxNoteHighlightColors[value];
}
