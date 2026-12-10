import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { cosArray, cosDict, cosName, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { evaluateContentStreamToDisplayList } from "./evaluator.js";
import { parseContentEvents, parseContentStream } from "./parser.js";
import { parseContentOperators } from "./operator-parser.js";
import { serializeContentAst, serializeContentEventChunks } from "./serializer.js";

const content = new TextEncoder().encode(
  "/P <</MCID 7>> BDC q 1 0 0 1 20 30 cm EMC " +
  "/Figure <</MCID 8>> BDC BT /F1 12 Tf (A) Tj ET Q " +
  "BT /F1 12 Tf (B) Tj ET EMC BT /F1 12 Tf (C) Tj ET"
);

for (const [name, parse] of [["buffered", parseContentStream], ["streamed", parseContentEvents]] as const) {
  test(`${name} graphics restores leave marked-content metadata intact`, () => {
    const display = evaluateContentStreamToDisplayList({ pageIndex: 0, width: 100, height: 100, nodes: [...parse(content)] });
    expect(display.glyphs.map(glyph => ({ text: glyph.unicode, mcid: glyph.mcid, origin: glyph.matrix.slice(4) }))).toEqual([
      { text: "A", mcid: 8, origin: [20, 30] },
      { text: "B", mcid: 8, origin: [0, 0] },
      { text: "C", mcid: undefined, origin: [0, 0] },
    ]);
  });
}

test("buffered serialization preserves crossed graphics and tagging scopes", () => {
  const serialized = serializeContentAst(parseContentStream(content));
  const evaluate = (bytes: Uint8Array) => evaluateContentStreamToDisplayList({ pageIndex: 0, width: 100, height: 100, nodes: [...parseContentEvents(bytes)] });
  expect(evaluate(serialized)).toEqual(evaluate(content));
});

test("streamed serialization preserves Q and EMC at their original boundaries", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  const chunks: Uint8Array[] = [];
  for await (const chunk of serializeContentEventChunks(parseContentEvents(content), { fs: fs, directory: "/scratch" })) chunks.push(chunk);
  const operators = (bytes: Uint8Array) => [...parseContentOperators(bytes)].map(({ operator }) => operator);
  expect(operators(Buffer.concat(chunks))).toEqual(operators(content));
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

test("graphics scopes opened in hidden tags restore state after the tag ends", () => {
  const doc = PdfDocument.create();
  const layer = doc.cos.allocateObject(cosDict({ Type: cosName("OCG") }));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "OCProperties", cosDict({ D: cosDict({ OFF: cosArray([layer]) }) }));
  const bytes = new TextEncoder().encode("/OC /Hidden BDC q EMC 1 0 0 1 20 30 cm Q BT /F1 12 Tf (A) Tj ET");
  for (const parse of [parseContentEvents, parseContentStream]) {
    const display = evaluateContentStreamToDisplayList({ pageIndex: 0, width: 100, height: 100,
      cosDoc: doc.cos, resourcesDict: cosDict({ Properties: cosDict({ Hidden: layer }) }), nodes: [...parse(bytes)] });
    expect(display.glyphs[0]?.matrix.slice(4)).toEqual([0, 0]);
  }
});
