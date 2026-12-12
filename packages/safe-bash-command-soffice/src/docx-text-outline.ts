import { cosNumber, type DrawTextOptions, type PdfPage } from "@poe-code/pdf-ast";

/** Writer contours use white interiors and a fixed quarter-point foreground stroke. */
export function drawOutlinedText(page: PdfPage, text: string, options: DrawTextOptions): void {
  page.drawText(text, {...options, color: {r: 1, g: 1, b: 1}});
  const content = page.getContentAst(), drawing = content.pop()!, color = options.color ?? {r: 0, g: 0, b: 0};
  content.push({kind: "graphics-group", ops: [
    {kind: "state-op", operator: "RG", operands: [color.r, color.g, color.b].map(value => cosNumber(value))},
    {kind: "state-op", operator: "w", operands: [cosNumber(0.25)]},
    {kind: "text-object", commands: [{kind: "render-mode", mode: 2}]},
    drawing
  ]});
  page.setContentAst(content);
}
