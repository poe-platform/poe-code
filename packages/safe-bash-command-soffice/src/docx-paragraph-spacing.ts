/** Word paragraph spacing is an unsigned twip measure; PDF layout uses points. */
export function docxParagraphSpacing(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  value = value.trim();
  if (!value || value.length > 64 || [...value].some(character => character < "0" || character > "9"))
    throw new Error("Invalid DOCX paragraph spacing");
  const twips = Number(value);
  if (!Number.isSafeInteger(twips) || twips > 0xffffffff) throw new Error("Invalid DOCX paragraph spacing");
  return twips / 20;
}

/** Direct beforeLines/afterLines use hundredths of a fixed 240-twip line, independent of font size. */
export function docxParagraphLineCount(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  value = value.trim();
  if (!value || value.length > 64 || [...value].some(character => character < "0" || character > "9"))
    throw new Error("Invalid DOCX paragraph spacing");
  const twips = Math.trunc(Number(value) * 240 / 100);
  if (!Number.isSafeInteger(twips) || twips > 0xffffffff) throw new Error("Invalid DOCX paragraph spacing");
  return String(twips);
}
