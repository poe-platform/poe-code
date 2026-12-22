import {encodePng, cosDict, cosName, cosNumber, dictGet, dictSet, type PdfDocument, type PdfPage} from "@poe-code/pdf-ast";
import {shadowMask} from "./retained-slide-shadow.js";
import {odtLength} from "./odt-length.js";

export interface OdtPictureDrawShadow {
  x: number;
  y: number;
  color: number;
  opacity: number;
  blur: number;
}

/** Draw pictures retain signed point offsets and alpha, without Writer frame spacing. */
export function odtPictureDrawShadow(attributes: ReadonlyMap<string, string>, parent: string | undefined): OdtPictureDrawShadow | undefined {
  if (parent || attributes.get("run-through") !== "foreground" || attributes.get("shadow") !== "visible") return;
  const blur = odtLength(attributes.get("shadow-blur") ?? "0pt");
  if (blur < 0) throw new Error("Invalid ODT picture shadow blur");
  const value = attributes.get("shadow-opacity")?.trim() ?? "100%", percent = Number(value.slice(0, -1));
  if (!value.endsWith("%") || !value.slice(0, -1).trim() || !Number.isFinite(percent) || percent < 0 || percent > 100)
    throw new Error("Invalid ODT picture shadow opacity");
  // Draw rounds transparency to a byte before PDF truncates it to percent.
  const opacity = (100 - Math.trunc(Math.round((100 - percent) * 255 / 100) * 100 / 255)) / 100;
  if (!opacity) return;
  const color = attributes.get("shadow-color") ?? "#808080";
  if (color.length !== 7 || color[0] !== "#" || ![...color.slice(1)].every(char => "0123456789abcdefABCDEF".includes(char)))
    throw new Error("Invalid ODT picture shadow color");
  return {x: odtLength(attributes.get("shadow-offset-x") ?? "0pt"), y: odtLength(attributes.get("shadow-offset-y") ?? "0pt"), color: parseInt(color.slice(1), 16), opacity, blur};
}

export function paintOdtPictureDrawShadow(doc: PdfDocument, page: PdfPage, shadow: OdtPictureDrawShadow | undefined, x: number, y: number, width: number, height: number): void {
  if (!shadow) return;
  if (shadow.blur > 0) {
    const steps = shadowMask(width, height, 0, shadow.blur);
    let step = steps.next();
    while (!step.done) step = steps.next();
    const {mask, columns, rows, extentX, extentY} = step.value;
    const data = new Uint8Array(mask.length * 4);
    for (let i = 0; i < mask.length; i++) {
      data[i * 4] = shadow.color >> 16 & 255; data[i * 4 + 1] = shadow.color >> 8 & 255; data[i * 4 + 2] = shadow.color & 255;
      data[i * 4 + 3] = Math.round(mask[i]! * shadow.opacity);
    }
    const nodes = page.getContentAst(), picture = nodes.pop()!;
    page.setContentAst(nodes);
    page.drawImage(doc.embedPng(encodePng({width: columns, height: rows, data})),
      {x: x + shadow.x - shadow.blur, y: y - shadow.y - shadow.blur, width: extentX, height: extentY});
    const painted = page.getContentAst(), blur = painted.pop()!;
    painted.push({kind: "graphics-group", ops: [blur, picture]});
    page.setContentAst(painted);
    return;
  }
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
