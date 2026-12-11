/** Word stores the resolved theme paint in val; tint/shade metadata must not be applied twice. */
export function docxRunColor(value: string | undefined, themed: boolean): string | undefined {
  if (themed && value === undefined) throw new Error("Unsupported DOCX run color: theme color without an RGB fallback");
  if (value === "auto") return "000000";
  if (value?.length !== 6 || !Array.from(value).every(char => "0123456789abcdefABCDEF".includes(char)))
    throw new Error("Unsupported DOCX run color: expected six-digit RGB or auto");
  return value;
}
