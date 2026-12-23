import { expect, test } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";

// Recorded librsvg 2.58.0/Cairo render_document pixels at 96 DPI.
const cases = [
  [0, false, "00000000", "00000000", "00000000"],
  [0.25, false, "ff000040", "0000ff40", "6d009270"],
  [0.5, false, "ff000080", "0000ff80", "5500aac0"],
  [0.75, false, "ff0000bf", "0000ffbf", "3300ccef"],
  [1, false, "ff0000ff", "0000ffff", "0000ffff"],
  [0, true, "ffffffff", "ffffffff", "ffffffff"],
  [0.25, true, "ffbfbfff", "bfbfffff", "bf8fcfff"],
  [0.5, true, "ff7f7fff", "7f7fffff", "7f3fbfff"],
  [0.75, true, "ff4040ff", "4040ffff", "4010cfff"],
  [1, true, "ff0000ff", "0000ffff", "0000ffff"],
] as const;

test.each(cases.flatMap(([opacity, white, single, group, separate]) =>
  ["group", "use", "opacity", "fill-opacity"].map(kind => ({ opacity, white, single, group, separate, kind }))
))("composites $kind=$opacity (white=$white)", async ({ opacity, white, single, group, separate, kind }) => {
  const attribute = kind === "opacity" || kind === "fill-opacity" ? ` ${kind}="${opacity}"` : "";
  const rectangles = `<rect x="4" y="4" width="16" height="16" fill="red"${attribute}/><rect x="12" y="12" width="16" height="16" fill="blue"${attribute}/>`;
  const body = kind === "group" ? `<g opacity="${opacity}">${rectangles}</g>`
    : kind === "use" ? `<defs><g id="paint">${rectangles}</g></defs><use href="#paint" opacity="${opacity}"/>` : rectangles;
  const background = white ? '<rect width="32" height="32" fill="white"/>' : "";
  const image = decodePng(await renderSvgDocument(`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32">${background}${body}</svg>`, "png"));
  for (const [x, y, expected] of [
    [0, 0, white ? "ffffffff" : "00000000"],
    [4, 4, single],
    [12, 12, kind === "group" || kind === "use" ? group : separate],
  ] as const) {
    const offset = (y * image.width + x) * 4;
    expect(Buffer.from(image.data.subarray(offset, offset + 4)).toString("hex"), `pixel (${x},${y})`).toEqual(expected);
  }
});
