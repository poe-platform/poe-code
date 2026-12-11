/** Clear shading uses the background fill; solid shading uses the foreground color. */
export function docxCellShading(value: string | undefined, fill: string | undefined, color: string | undefined, themed: boolean): string | undefined {
  if (value === "nil") return undefined;
  if (themed || value !== undefined && value !== "clear" && value !== "solid")
    throw new Error("Unsupported DOCX cell shading: theme colors or patterns");
  const paint = value === "solid" ? color : fill;
  if (paint === undefined || paint === "auto") return undefined;
  if (paint.length !== 6 || !Array.from(paint).every(char => "0123456789abcdefABCDEF".includes(char)))
    throw new Error("Unsupported DOCX cell shading: expected six-digit RGB or auto");
  return paint;
}
