import { expect, it } from "vitest";
import { cosArray, cosDict, cosName, cosNumber, cosRef, cosStream, dictGet } from "../ast.js";
import { parseCosDocument } from "./parser.js";
import { serializeCosDocument } from "./writer.js";

it("counts a later page annotation even when the structure tree also references it", () => {
  const input = [
    { objectNumber: 1, generationNumber: 0, value: cosDict({ Type: cosName("Catalog"), Pages: cosRef(2), StructTreeRoot: cosRef(8) }) },
    { objectNumber: 2, generationNumber: 0, value: cosDict({ Type: cosName("Pages"), Count: cosNumber(2), Kids: cosArray([cosRef(3), cosRef(5)]) }) },
    ...[3, 5].flatMap(id => [
      { objectNumber: id, generationNumber: 0, value: cosDict({ Type: cosName("Page"), Parent: cosRef(2), Resources: cosDict({}), MediaBox: cosArray([0, 0, 100, 100].map(v => cosNumber(v))), Contents: cosRef(id + 1), ...(id === 5 ? { Annots: cosArray([cosRef(7)]) } : {}) }) },
      { objectNumber: id + 1, generationNumber: 0, value: cosStream(new TextEncoder().encode("q Q\n"), { compress: false }) },
    ]),
    { objectNumber: 7, generationNumber: 0, value: cosDict({ Type: cosName("Annot"), Subtype: cosName("Link"), P: cosRef(5), Rect: cosArray([0, 0, 10, 10].map(v => cosNumber(v))), StructParent: cosNumber(0) }) },
    { objectNumber: 8, generationNumber: 0, value: cosDict({ Type: cosName("StructTreeRoot"), K: cosDict({ Type: cosName("OBJR"), Obj: cosRef(7), Pg: cosRef(5) }) }) },
  ];
  const output = parseCosDocument(serializeCosDocument({ objects: input, rootRef: cosRef(1), linearize: true }));
  const hints = output.getDecodedStream(2)!;
  const view = new DataView(hints.buffer, hints.byteOffset, hints.byteLength);
  // qpdf 12.4.3 counts the page, content and annotation. A reference from
  // /StructTreeRoot does not remove the annotation from the page section.
  expect(view.getUint32(0) + view.getUint32(40)).toBe(3);
  const root = output.resolveDict(output.rootRef)!;
  const structure = output.resolveDict(dictGet(root, "StructTreeRoot"))!;
  const reference = output.resolveDict(dictGet(structure, "K"))!;
  expect(dictGet(output.resolveDict(dictGet(reference, "Obj"))!, "Subtype")).toMatchObject({ kind: "name", decoded: "Link" });
});
