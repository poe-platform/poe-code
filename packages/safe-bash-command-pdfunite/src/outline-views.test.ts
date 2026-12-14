import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { runPdfuniteCli } from "./index.js";

it("keeps buffered bookmark coordinates with the installed PDF library", async () => {
  const source = PdfDocument.create(), page = source.addPage();
  const view = [cosName("XYZ"), { kind: "null" } as const, cosNumber(20), cosNumber(1.25)];
  dictSet(source.cos.resolveDict(source.cos.rootRef)!, "Outlines", cosDict({ First: cosDict({ Title: cosString("section"), Dest: cosArray([page.ref, ...view]) }) }));
  const input = source.save(), files = new Map([["in.pdf", input]]);
  assert.equal((await runPdfuniteCli(["in.pdf", "out.pdf"], files)).exitCode, 0);
  const output = PdfDocument.load(files.get("out.pdf")!);
  const root = output.cos.resolveDict(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "Outlines"))!;
  const item = output.cos.resolveDict(dictGet(root, "First"))!;
  const destination = output.cos.resolveArray(dictGet(item, "Dest"))!;
  assert.equal(destination.items[0]?.kind, "ref");
  assert.equal(destination.items[0]?.kind === "ref" && destination.items[0].objectNumber, output.getPage(0).ref.objectNumber);
  assert.deepEqual(destination.items.slice(1).map(node => node.kind === "name" ? node.decoded : node.kind === "number" ? node.value : null), ["XYZ", null, 20, 1.25]);
  assert.deepEqual(files.get("in.pdf"), input);
  files.set("out.pdf", input);
  await assert.rejects(runPdfuniteCli(["in.pdf", "out.pdf"], files, undefined, { limits: { maxOutputBytes: 1 } }), /limit/);
  assert.deepEqual(files.get("out.pdf"), input);
});
