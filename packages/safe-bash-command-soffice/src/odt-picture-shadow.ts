import {odtLength} from "./odt-length.js";

export interface OdtPictureShadow {width: number; left: boolean; top: boolean; color: number[]}

/** Writer frame shadows reserve space; they are not Draw picture effects. */
export function odtPictureShadow(value: string | undefined): OdtPictureShadow | undefined {
  if (value === undefined || value.trim() === "none") return undefined;
  // The ODF readers use local names; draw:shadow is a separate visibility flag.
  if (value.trim() === "visible" || value.trim() === "hidden") return undefined;
  const parts = value.replaceAll("\t", " ").replaceAll("\n", " ").replaceAll("\r", " ").split(" ").filter(Boolean), color = parts.find(part => part.startsWith("#")) ?? "#808080";
  const offsets = parts.filter(part => !part.startsWith("#"));
  if (offsets.length !== 2 || color.length !== 7 || ![...color.slice(1)].every(char => "0123456789abcdefABCDEF".includes(char)))
    throw new Error("Invalid ODT picture frame shadow");
  const x = odtLength(offsets[0]), y = odtLength(offsets[1]);
  // Writer averages hundredth-mm offsets, then stores one twip width.
  const twips = Math.round(Math.trunc((Math.round(Math.abs(x) * 2540 / 72) + Math.round(Math.abs(y) * 2540 / 72)) / 2) * 72 / 127);
  if (!Number.isSafeInteger(twips) || twips > 32767) throw new Error("Invalid ODT picture frame shadow width");
  const width = twips / 20;
  return width ? {width, left: x < 0, top: y < 0, color: [1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16) / 255)} : undefined;
}

export function odtPictureShadowBox(shadow: OdtPictureShadow, x: number, y: number, width: number, height: number) {
  const dx = Math.min(shadow.width, width), dy = Math.min(shadow.width, height);
  return {
    x: x + (shadow.left ? dx : 0), y: y + (shadow.top ? 0 : dy), width: width - dx, height: height - dy,
    rectangles: [
      {x: x + (shadow.left ? 0 : dx), y: y + (shadow.top ? height - dy : 0), width: width - dx, height: dy},
      {x: x + (shadow.left ? 0 : width - dx), y: y + dy, width: dx, height: Math.max(0, height - 2 * dy)}
    ]
  };
}
