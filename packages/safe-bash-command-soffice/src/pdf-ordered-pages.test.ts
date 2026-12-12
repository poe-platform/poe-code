import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pdfPageIndices } from "./pdf-filter.js";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { runSofficeCli, runSofficeFileCli } from "./index.js";

for (const [extension, input] of [
  ["txt", new TextEncoder().encode(Array.from({ length: 80 }, (_, i) => `L${i + 1}`).join("\n"))],
  ["xlsx", readFileSync(new URL("./fixtures/column-style.xlsx", import.meta.url))]
] as const) it(`preserves ordered ${extension} PDF selections through buffered and retained APIs`, async () => {
  const referenceFiles = new Map([[`/input.${extension}`, input]]);
  assert.equal((await runSofficeCli(["--convert-to", "pdf", `/input.${extension}`], referenceFiles)).exitCode, 0);
  const reference = PdfDocument.load(referenceFiles.get("/input.pdf")!);
  assert.equal(reference.pageCount, 2);
  for (const route of ["buffered", "retained"])
  for (const [range, order] of [["2-1", [1, 0]], ["2,1", [1, 0]], ["1-2", [0, 1]], ["1", [0]], ["2", [1]], ["2,1-2", [1, 0, 1]]] as const) {
    const args = ["--convert-to", `pdf:writer_pdf_Export:${JSON.stringify({ PageRange: { type: "string", value: range } })}`, `/input.${extension}`];
    const files = new Map([[`/input.${extension}`, input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, `/input.${extension}`, input);
    const result = route === "buffered" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, { filesystem:fs, stdout: { async write() {} }, stderr: { async write() {} } });
    assert.equal(result.exitCode, 0, `${route}: ${range}`);
    const actual = PdfDocument.load(route === "buffered" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(actual.pageCount, order.length, `${route}: ${range}`);
    for (const [index, source] of order.entries()) {
      assert.equal(actual.getPage(index).extractText(), reference.getPage(source).extractText(), `${route}: ${range}`);
      assert.deepEqual(actual.getPage(index).evaluateDisplayList().paths, reference.getPage(source).evaluateDisplayList().paths, `${route}: ${range}`);
    }
  }
});

it("rejects malformed page selections instead of silently selecting page one", () => {
  for (const range of ["1.5-2", "wat", "1,,2", "1-2-3", "999", "0", "1e0"]) assert.throws(() => pdfPageIndices(range, 2), /PageRange/);
});
