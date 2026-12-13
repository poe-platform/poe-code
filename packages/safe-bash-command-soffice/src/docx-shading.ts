/** Clear shading uses the background fill; solid shading uses the foreground color. */
export function docxShading(value: string | undefined, fill: string | undefined, color: string | undefined, themed: boolean, scope: "cell" | "paragraph", inherited?: string, tableFill?: string): string | undefined {
  // A bare direct-cell nil emits no background property; explicit attributes still reset it.
  if (value === "nil") return scope === "cell" && fill === undefined && color === undefined && !themed ? inherited : undefined;
  if (themed || value !== undefined && value !== "clear" && value !== "solid")
    throw new Error(`Unsupported DOCX ${scope} shading: theme colors or patterns`);
  const paint = value === "solid" ? color : fill;
  // Explicit auto clears the cell layer, revealing only the table backdrop.
  if (scope === "cell" && value !== "solid" && paint === "auto") return tableFill;
  if (paint === undefined || paint === "auto") return undefined;
  if (paint.length !== 6 || !Array.from(paint).every(char => "0123456789abcdefABCDEF".includes(char)))
    throw new Error(`Unsupported DOCX ${scope} shading: expected six-digit RGB or auto`);
  return paint;
}
