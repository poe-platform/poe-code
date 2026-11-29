import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { runPdfseparateCli } from "./index.js";

function fixture() {
  const doc = PdfDocument.create();
  for (let p = 1; p <= 3; p++) doc.addPage([100 + p, 200]).drawText(`Page ${p}`, { x: 1, y: 2 });
  return doc.save();
}
it("extracts a selected range with zero padding and escaped percent signs", async () => {
  const files = new Map([["in.pdf", fixture()]]);
  assert.equal((await runPdfseparateCli(["-f", "2", "-l", "3", "in.pdf", "%%page-%03d.pdf"], files)).exitCode, 0);
  assert.equal(files.has("%page-001.pdf"), false);
  for (const p of [2, 3]) {
    const page = PdfDocument.load(files.get(`%page-00${p}.pdf`)!);
    assert.equal(page.pageCount, 1); assert.ok(page.extractText().includes(`Page ${p}`));
    assert.equal(page.getPage(0).getSize().width, 100 + p);
  }
});
it("requires a valid integer pattern for multiple pages, permits a literal single-page destination", async () => {
  for (const pattern of ["out.pdf", "out-%s.pdf", "out-%%d.pdf"]) {
    const files = new Map([["in.pdf", fixture()]]);
    assert.equal((await runPdfseparateCli(["in.pdf", pattern], files)).exitCode, 99);
    assert.equal(files.size, 1);
  }
  const files = new Map([["in.pdf", fixture()]]);
  assert.equal((await runPdfseparateCli(["-f", "2", "-l", "2", "in.pdf", "out.pdf"], files)).exitCode, 0);
  assert.ok(PdfDocument.load(files.get("out.pdf")!).extractText().includes("Page 2"));
});
it("bounds output, page count, filename width and cancellation", async () => {
  for (const limits of [{ maxInputBytes: 1 }, { maxOutputBytes: 1 }, { maxPages: 1 }, { maxObjects: 1 }]) {
    await assert.rejects(runPdfseparateCli(["in.pdf", "out-%d.pdf"], new Map([["in.pdf", fixture()]]), undefined, { limits }), /limit/i);
  }
  await assert.rejects(runPdfseparateCli(["in.pdf", "out-%999999999d.pdf"], new Map([["in.pdf", fixture()]])), /limit/i);
  const controller = new AbortController(); controller.abort(new Error("cancelled"));
  await assert.rejects(runPdfseparateCli(["in.pdf", "out-%d.pdf"], new Map([["in.pdf", fixture()]]), controller.signal), /cancelled/);
});

for (const [flag, stderr] of [
  ["-f", "Internal Error: Illegal pageNo: -1(3)\n"],
  ["-l", "Command Line Error: Wrong page range given: the first page (1) can not be after the last page (-1).\n"],
]) {
  it(`rejects negative ${flag} without changing files`, async () => {
    const files = new Map([["in.pdf", fixture()], ["page-1.pdf", new TextEncoder().encode("original")]]);
    const original = new Map(files);
    assert.deepEqual(await runPdfseparateCli([flag!, "-1", "in.pdf", "page-%d.pdf"], files), { exitCode: 99, stdout: "", stderr });
    assert.deepEqual(files, original);
  });
}

for (const first of [1, 2, 3]) {
  it(`extracts remaining pages before reporting an oversized last page from ${first}`, async () => {
    const files = new Map([["in.pdf", fixture()]]);
    const args = [...(first === 1 ? [] : ["-f", String(first)]), "-l", "10", "in.pdf", "page-%d.pdf"];
    assert.deepEqual(await runPdfseparateCli(args, files), {
      exitCode: 99, stdout: "", stderr: "Internal Error: Illegal pageNo: 4(3)\n",
    });
    assert.deepEqual([...files.keys()], ["in.pdf", ...Array.from({ length: 4 - first }, (_, i) => `page-${first + i}.pdf`)]);
    for (let page = first; page <= 3; page++) {
      const output = PdfDocument.load(files.get(`page-${page}.pdf`)!);
      assert.equal(output.pageCount, 1);
      assert.ok(output.extractText().includes(`Page ${page}`));
    }
  });
}
for (const args of [["-f", "5", "-l", "3"], ["-f", "20"], ["-f", "20", "-l", "30"]]) {
  it(`rejects an invalid first page without outputs: ${args.join(" ")}`, async () => {
    const files = new Map([["in.pdf", fixture()]]);
    assert.deepEqual(await runPdfseparateCli([...args, "in.pdf", "page-%d.pdf"], files), {
      exitCode: 99, stdout: "", stderr: `Command Line Error: Wrong page range given: the first page (${args[1]}) can not be after the last page (3).\n`,
    });
    assert.equal(files.size, 1);
  });
}
