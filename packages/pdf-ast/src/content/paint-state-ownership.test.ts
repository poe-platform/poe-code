import { expect, it } from "vitest";
import { cosDict, type PdfEvaluatedImage, type PdfPaintOperation } from "../ast.js";
import { evaluateContentSteps } from "./evaluator.js";
import { parseContentStream } from "./parser.js";

it("keeps emitted paint state independent of later scopes and caller-owned images", () => {
  const resources = cosDict({
    Shading: cosDict({ S: cosDict() }),
    ExtGState: cosDict({ GS: cosDict({ TR: cosDict() }) })
  });
  const image: PdfEvaluatedImage = Object.freeze({
    name: "shared", matrix: [10, 0, 0, 10, 0, 0] as const,
    width: 1, height: 1, bitsPerComponent: 8, colorSpace: "rgb",
    decodedRgba: Uint8Array.of(0, 255, 0, 255)
  });
  const transferMaps = [Uint8Array.from({ length: 256 }, (_, i) => 255 - i)];
  const paint = "/S sh 0 0 5 5 re f BT /F1 12 Tf (A) Tj ET";
  const nodes = parseContentStream(new TextEncoder().encode(
    `q 0 0 m 20 0 l 10 20 l h W n /GS gs ${paint} Q ${paint}`
  ))[Symbol.iterator]();
  const work = evaluateContentSteps({ pageIndex: 0, width: 100, height: 100, resourcesDict: resources });
  const paints: PdfPaintOperation[] = [];
  let step = work.next();
  while (!step.done) {
    const request = step.value;
    if (request.kind === "node") step = work.next(nodes.next().value);
    else if (request.kind === "resolve") step = work.next({ kind: "resolved", node: request.node });
    else if (request.kind === "font") step = work.next(undefined);
    else if (request.kind === "shading") step = work.next({ kind: "shading", image });
    else if (request.kind === "transfer-functions") step = work.next({ kind: "transfer-functions", value: transferMaps });
    else if (request.kind === "paint") { paints.push(request.operation); step = work.next(); }
    else throw new Error(`Unexpected request: ${request.kind}`);
  }
  expect(paints.map(paint => paint.kind)).toEqual(["image", "path", "glyph", "image", "path", "glyph"]);
  for (const paint of paints.slice(0, 3)) {
    expect(paint.value.clipPaths).toHaveLength(1);
    expect(paint.kind !== "group" && paint.value.transferMaps).toBe(transferMaps);
  }
  for (const paint of paints.slice(3)) {
    expect(paint.value.clipPaths).toBeUndefined();
    expect(paint.kind !== "group" && paint.value.transferMaps).toBeUndefined();
  }
  expect(paints[0]!.value).not.toBe(image);
  expect(paints[3]!.value).toBe(image);
  expect(image.clipPaths).toBeUndefined();
  expect(image.transferMaps).toBeUndefined();
});
