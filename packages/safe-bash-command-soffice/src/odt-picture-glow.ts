import {encodePng, type PdfDocument, type PdfPage} from "@poe-code/pdf-ast";
import {odtLength} from "./odt-length.js";
import {shadowMask} from "./retained-slide-shadow.js";

export interface OdtPictureGlow {
  radius: number;
  color: number;
  opacity: number;
}

export function odtPictureGlow(attributes: ReadonlyMap<string, string>, parent: string | undefined): OdtPictureGlow | undefined {
  if (parent || attributes.get("run-through") !== "foreground" || !attributes.has("glow-radius")) return;
  const radius = odtLength(attributes.get("glow-radius"));
  if (radius < 0) throw new Error("Invalid ODT picture glow radius");
  const value = attributes.get("glow-transparency")?.trim() ?? "0%", percent = Number(value.slice(0, -1));
  if (!value.endsWith("%") || !value.slice(0, -1).trim() || !Number.isFinite(percent) || percent < 0 || percent > 100)
    throw new Error("Invalid ODT picture glow transparency");
  const color = attributes.get("glow-color") ?? "#000000";
  if (color.length !== 7 || color[0] !== "#" || ![...color.slice(1)].every(char => "0123456789abcdefABCDEF".includes(char)))
    throw new Error("Invalid ODT picture glow color");
  if (!radius || percent === 100) return;
  return {radius, color: parseInt(color.slice(1), 16), opacity: (255 - Math.round(percent * 255 / 100)) / 255};
}

export function paintOdtPictureGlow(doc: PdfDocument, page: PdfPage, glow: OdtPictureGlow | undefined, x: number, y: number, width: number, height: number): void {
  if (!glow) return;
  // Grow the silhouette by half the radius, then blur the expanded boundary.
  const steps = shadowMask(width, height, 0, glow.radius / 2, glow.radius / 2);
  let step = steps.next();
  while (!step.done) step = steps.next();
  const {mask, columns, rows, extentX, extentY} = step.value;
  const data = new Uint8Array(mask.length * 4);
  for (let i = 0; i < mask.length; i++) {
    data[i * 4] = glow.color >> 16 & 255; data[i * 4 + 1] = glow.color >> 8 & 255; data[i * 4 + 2] = glow.color & 255;
    data[i * 4 + 3] = Math.round(mask[i]! * glow.opacity);
  }
  const nodes = page.getContentAst(), picture = nodes.pop()!;
  page.setContentAst(nodes);
  page.drawImage(doc.embedPng(encodePng({width: columns, height: rows, data})),
    {x: x - glow.radius, y: y - glow.radius, width: extentX, height: extentY});
  const painted = page.getContentAst(), halo = painted.pop()!;
  painted.push({kind: "graphics-group", ops: [halo, picture]});
  page.setContentAst(painted);
}
