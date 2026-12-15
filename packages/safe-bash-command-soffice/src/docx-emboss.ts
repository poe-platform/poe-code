import {cosNumber, type PdfContentNode} from "@poe-code/pdf-ast";

/** Writer drawRelief paints both passes of a single underline. Its relief color
 * follows the text, while its foreground keeps the independently authored RGB. */
export function docxReliefUnderline(left: number, right: number, y: number, width: number, color = "000000", underlineColor = color, offset = 0.3): PdfContentNode {
  const relief = color === "000000" || color.toUpperCase() === "FFFFFF" ? 0 : 192 / 255;
  const foreground = underlineColor === "000000" ? [1, 1, 1] : [0, 2, 4].map(i => parseInt(underlineColor.slice(i, i + 2), 16) / 255);
  return {kind: "marked-content", tag: "Artifact", children: [{kind: "graphics-group", ops: [
    {kind: "state-op", operator: "w", operands: [cosNumber(width)]},
    {kind: "state-op", operator: "RG", operands: [relief, relief, relief].map(value => cosNumber(value))},
    {kind: "path-op", segments: [{kind: "move", x: left + offset, y: y - offset}, {kind: "line", x: right + offset, y: y - offset}], paint: "S"},
    {kind: "state-op", operator: "RG", operands: foreground.map(value => cosNumber(value))},
    {kind: "path-op", segments: [{kind: "move", x: left, y}, {kind: "line", x: right, y}], paint: "S"}
  ]}]};
}
