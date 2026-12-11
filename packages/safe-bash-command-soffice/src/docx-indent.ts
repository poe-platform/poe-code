export interface DocxIndent { readonly left: number; readonly firstLine: number; readonly right?: number }

/** Word stores paragraph offsets in twips; hanging takes precedence over firstLine. */
export function docxIndent(left?: string, firstLine?: string, hanging?: string, right?: string): DocxIndent {
  const points = (value: string | undefined, signed = false) => {
    if (value === undefined) return 0;
    value = value.trim();
    const digits = signed && value.startsWith("-") ? value.slice(1) : value;
    if (!digits || value.length > 64 || [...digits].some(character => character < "0" || character > "9")) throw new Error("Invalid DOCX paragraph indent");
    const twips = Number(value);
    if (!Number.isSafeInteger(twips)) throw new Error("Invalid DOCX paragraph indent");
    return twips / 20;
  };
  return {left: points(left, true), right: points(right, true), firstLine: hanging === undefined ? points(firstLine) : -points(hanging)};
}
