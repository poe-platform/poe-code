import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { runPdfseparateCli } from "./index.js";

function fixture() {
  const doc = PdfDocument.create();
  for (let p = 1; p <= 3; p++) doc.addPage([100 + p, 200]).drawText(`Page ${p}`, { x: 1, y: 2 });
  return doc.save();
}
for (const flag of ["-f", "-l"]) {
  for (const token of ["+2", "+02", "+0002", "+0"]) {
    it(`extracts the unsigned equivalent of ${flag} ${token}`, async () => {
      const input = fixture(), original = input.slice();
      const expected = new Map([["in.pdf", input]]), files = new Map([["in.pdf", input]]);
      const unsigned = await runPdfseparateCli([flag, token.slice(1), "in.pdf", "page-%d.pdf"], expected);
      assert.deepEqual(unsigned, { exitCode: 0, stdout: "", stderr: "" });
      assert.deepEqual(await runPdfseparateCli([flag, token, "in.pdf", "page-%d.pdf"], files), unsigned);
      assert.deepEqual(files, expected);
      const pages = token === "+0" ? [1, 2, 3] : flag === "-f" ? [2, 3] : [1, 2];
      assert.deepEqual([...files.keys()], ["in.pdf", ...pages.map(page => `page-${page}.pdf`)]);
      for (const page of pages) {
        const output = PdfDocument.load(files.get(`page-${page}.pdf`)!);
        assert.equal(output.pageCount, 1);
        assert.ok(output.extractText().includes(`Page ${page}`));
        assert.deepEqual(output.getPage(0).getSize(), { width: 100 + page, height: 200 });
      }
      assert.deepEqual(input, original);
    });
  }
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
    assert.deepEqual(await runPdfseparateCli(["in.pdf", pattern], files), {
      exitCode: 99, stdout: "", stderr: `Syntax Error: '${pattern}' must contain '%d' (or any variant respecting printf format) if more than one page should be extracted, in order to print the page number\n`,
    });
    assert.equal(files.size, 1);
  }
  const files = new Map([["in.pdf", fixture()]]);
  assert.equal((await runPdfseparateCli(["-f", "2", "-l", "2", "in.pdf", "out.pdf"], files)).exitCode, 0);
  assert.ok(PdfDocument.load(files.get("out.pdf")!).extractText().includes("Page 2"));
});
// Recorded contract: Poppler 24.08.0 utils/pdfseparate.cc extractPages.
for (const pattern of ["out-%d-%d.pdf", "out-%d-%s.pdf", "out-%.pdf", "out-%3d.pdf", "out-%01d.pdf", "out-%010d.pdf", "out-%999999999d.pdf"]) {
  it(`rejects the complete invalid single-page template ${pattern} without writes`, async () => {
    const files = new Map([["in.pdf", fixture()], ["out-2-%d.pdf", new TextEncoder().encode("original")]]);
    const original = new Map(files);
    assert.deepEqual(await runPdfseparateCli(["-f", "2", "-l", "2", "in.pdf", pattern], files), {
      exitCode: 99, stdout: "", stderr: `Syntax Error: '${pattern}' can only contain one '%d' pattern\n`,
    });
    assert.deepEqual(files, original);
  });
}
it("bounds output, page count and cancellation", async () => {
  for (const limits of [{ maxInputBytes: 1 }, { maxOutputBytes: 1 }, { maxPages: 1 }, { maxObjects: 1 }]) {
    await assert.rejects(runPdfseparateCli(["in.pdf", "out-%d.pdf"], new Map([["in.pdf", fixture()]]), undefined, { limits }), /limit/i);
  }
  const controller = new AbortController(); controller.abort(new Error("cancelled"));
  await assert.rejects(runPdfseparateCli(["in.pdf", "out-%d.pdf"], new Map([["in.pdf", fixture()]]), controller.signal), /cancelled/);
});

it("validates templates before extracting multiple pages and keeps escaped suffixes", async () => {
  for (const pattern of ["out-%d-%d.pdf", "out-%d-%s.pdf", "out-%3d.pdf"]) {
    const files = new Map([["in.pdf", fixture()]]);
    const stderr = pattern === "out-%3d.pdf"
      ? `Syntax Error: '${pattern}' must contain '%d' (or any variant respecting printf format) if more than one page should be extracted, in order to print the page number\n`
      : `Syntax Error: '${pattern}' can only contain one '%d' pattern\n`;
    assert.deepEqual(await runPdfseparateCli(["in.pdf", pattern], files), { exitCode: 99, stdout: "", stderr });
    assert.equal(files.size, 1);
  }
  const files = new Map([["in.pdf", fixture()]]);
  assert.deepEqual(await runPdfseparateCli(["-f", "2", "-l", "2", "in.pdf", "out-%09d-%%.pdf"], files), { exitCode: 0, stdout: "", stderr: "" });
  assert.ok(PdfDocument.load(files.get("out-000000002-%.pdf")!).extractText().includes("Page 2"));
});

it("requires a page pattern for the requested range even beyond the last input page", async () => {
  for (const first of [3, 20]) {
    const files = new Map([["in.pdf", fixture()]]);
    assert.deepEqual(await runPdfseparateCli(["-f", String(first), "-l", "30", "in.pdf", "out.pdf"], files), {
      exitCode: 99, stdout: "", stderr: "Syntax Error: 'out.pdf' must contain '%d' (or any variant respecting printf format) if more than one page should be extracted, in order to print the page number\n",
    });
    assert.equal(files.size, 1);
  }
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
for (const [args, stderr] of [
  [["-f", "5", "-l", "3"], "Command Line Error: Wrong page range given: the first page (5) can not be after the last page (3).\n"],
  [["-f", "20"], "Command Line Error: Wrong page range given: the first page (20) can not be after the last page (3).\n"],
  [["-f", "20", "-l", "30"], "Internal Error: Illegal pageNo: 20(3)\n"],
  [["-f", "30", "-l", "20"], "Command Line Error: Wrong page range given: the first page (30) can not be after the last page (20).\n"],
] as const) {
  it(`rejects an invalid first page without outputs: ${args.join(" ")}`, async () => {
    const files = new Map([["in.pdf", fixture()]]);
    assert.deepEqual(await runPdfseparateCli([...args, "in.pdf", "page-%d.pdf"], files), {
      exitCode: 99, stdout: "", stderr,
    });
    assert.equal(files.size, 1);
  });
}
