/** Exact Word row heights are unsigned twips; retain that precision until layout. */
export function docxExactRowHeight(value: string | undefined, rule: string | undefined): number | undefined {
  if (rule !== "exact") return undefined;
  value = value?.trim();
  if (!value || value.length > 64 || [...value].some(character => character < "0" || character > "9"))
    throw new Error("Invalid DOCX exact row height");
  const twips = Number(value);
  if (!Number.isSafeInteger(twips) || twips > 0xffffffff) throw new Error("Invalid DOCX exact row height");
  return twips;
}
