import {cosDict, cosName, cosNumber, dictGet, dictSet, type PdfDocument, type PdfPage} from "@poe-code/pdf-ast";
import {odtLength} from "./odt-length.js";

export interface OdtPictureDrawShadow {
  x: number;
  y: number;
  color: number;
  opacity: number;
}

/** Draw pictures retain signed point offsets and alpha, without Writer frame spacing. */
export function odtPictureDrawShadow(attributes: ReadonlyMap<string, string>, parent: string | undefined): OdtPictureDrawShadow | undefined {
  if (parent || attributes.get("run-through") !== "foreground" || attributes.get("shadow") !== "visible") return;
  // Blurred shadows need a separate raster effect, not a hard rectangle.
  if (odtLength(attributes.get("shadow-blur") ?? "0pt") !== 0) return;
  const value = attributes.get("shadow-opacity")?.trim() ?? "100%", percent = Number(value.slice(0, -1));
  if (!value.endsWith("%") || !value.slice(0, -1).trim() || !Number.isFinite(percent) || percent < 0 || percent > 100)
    throw new Error("Invalid ODT picture shadow opacity");
  // Draw rounds transparency to a byte before PDF truncates it to percent.
  const opacity = (100 - Math.trunc(Math.round((100 - percent) * 255 / 100) * 100 / 255)) / 100;
  if (!opacity) return;
  const color = attributes.get("shadow-color") ?? "#808080";
  if (color.length !== 7 || color[0] !== "#" || ![...color.slice(1)].every(char => "0123456789abcdefABCDEF".includes(char)))
    throw new Error("Invalid ODT picture shadow color");
  return {x: odtLength(attributes.get("shadow-offset-x") ?? "0pt"), y: odtLength(attributes.get("shadow-offset-y") ?? "0pt"), color: parseInt(color.slice(1), 16), opacity};
}

export function paintOdtPictureDrawShadow(doc: PdfDocument, page: PdfPage, shadow: OdtPictureDrawShadow | undefined, x: number, y: number, width: number, height: number): void {
  if (!shadow) return;
  const resources = page.getResourcesDict(), states = doc.cos.resolveDict(dictGet(resources, "ExtGState")) ?? cosDict({});
  const name = `DrawShadowAlpha${Math.round(shadow.opacity * 100)}`;
  dictSet(states, name, cosDict({ca: cosNumber(shadow.opacity)}));
  dictSet(resources, "ExtGState", states);
  const nodes = page.getContentAst(), picture = nodes.pop()!;
  nodes.push({kind: "graphics-group", ops: [{kind: "graphics-group", ops: [
    {kind: "state-op", operator: "gs", operands: [cosName(name)]},
    {kind: "state-op", operator: "rg", operands: [16, 8, 0].map(shift => cosNumber((shadow.color >> shift & 255) / 255))},
    {kind: "path-op", segments: [{kind: "rect", x: x + shadow.x, y: y - shadow.y, width, height}], paint: "f"}
  ]}, picture]});
  page.setContentAst(nodes);
}
