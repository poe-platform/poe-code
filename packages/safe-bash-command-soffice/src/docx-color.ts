/** Only direct RGB and automatic text paint are supported; theme colors need resolution. */
export function docxRunColor(value: string | undefined, themed: boolean): string | undefined {
  if (themed) throw new Error("Unsupported DOCX run color: theme colors, tints and shades");
  if (value === "auto") return undefined;
  if (value?.length !== 6 || !Array.from(value).every(char => "0123456789abcdefABCDEF".includes(char)))
    throw new Error("Unsupported DOCX run color: expected six-digit RGB or auto");
  return value;
}
