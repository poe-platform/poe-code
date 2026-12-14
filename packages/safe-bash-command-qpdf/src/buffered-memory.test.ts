import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, PdfMemoryBudget } from "@poe-code/pdf-ast";
import { runQpdfCli, runQpdfCliSync } from "./index.js";

for (const sync of [false, true]) test(`buffered qpdf shares memory and preserves output (sync=${sync})`, async () => {
  const document = PdfDocument.create(); document.addPage().drawText("same output", { x: 10, y: 20 });
  const files = new Map([["in.pdf", document.save()], ["out.pdf", new TextEncoder().encode("KEEP")]]);
  const argv = ["in.pdf", "out.pdf", "--rotate=+90:1"];
  const parent = new PdfMemoryBudget(16777216);
  const run = async (maximum: number) => sync
    ? runQpdfCliSync(argv, files, { limits: { maxMemoryBytes: maximum }, memoryBudget: parent })
    : runQpdfCli(argv, files, undefined, undefined, { limits: { maxMemoryBytes: maximum }, memoryBudget: parent });
  await assert.rejects(() => run(2048), /memory/);
  assert.equal(new TextDecoder().decode(files.get("out.pdf")), "KEEP");
  assert.equal(parent.liveBytes, 0);
  const held = parent.reserve(parent.maxMemoryBytes - 2048);
  await assert.rejects(() => run(16777216), /memory/); held();
  assert.equal(parent.liveBytes, 0);
  assert.equal((await run(16777216)).exitCode, 0);
  assert.equal(parent.liveBytes, 0);
  const expected = new Map(files); runQpdfCliSync(argv, expected);
  assert.deepEqual(files.get("out.pdf"), expected.get("out.pdf"));
  assert.equal(PdfDocument.load(files.get("out.pdf")!).getPage(0).getRotation(), 90);
});

test("buffered qpdf returns the shared allowance after cancellation", async () => {
  const document = PdfDocument.create(); document.addPage();
  const files = new Map([["in.pdf", document.save()], ["out.pdf", new TextEncoder().encode("KEEP")]]);
  const memoryBudget = new PdfMemoryBudget(16777216), controller = new AbortController();
  const work = runQpdfCli(["in.pdf", "out.pdf"], files, undefined, controller.signal, { memoryBudget });
  controller.abort(new Error("cancel PDF"));
  await assert.rejects(() => work, /cancel PDF/);
  assert.equal(memoryBudget.liveBytes, 0);
  assert.equal(new TextDecoder().decode(files.get("out.pdf")), "KEEP");
});
