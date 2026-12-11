/** Word's direct solid page color; automatic or absent paint leaves a white page. */
export function docxPageBackground(value: string | undefined): string | undefined {
  if (value === undefined || value === "auto") return undefined;
  if (value.length !== 6 || !Array.from(value).every(character => "0123456789abcdefABCDEF".includes(character)))
    throw new Error("Unsupported DOCX page background: expected six-digit RGB or auto");
  return value;
}
