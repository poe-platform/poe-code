import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { describe, expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, parsePdftkRangeToken, runPdftkCli } from "./index.js";

const cases = [
  { range: "1-end~3-5", pages: [1, 2, 6, 7, 8, 9, 10, 11, 12] },
  { range: "~2", pages: [1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] },
  { range: "~3-5", pages: [1, 2, 6, 7, 8, 9, 10, 11, 12] },
  { range: "1-6~2", pages: [1, 3, 4, 5, 6] },
];

describe("page exclusions", () => {
  it.each([
    ...cases,
    { range: "end-1~5-3", pages: [12, 11, 10, 9, 8, 7, 6, 2, 1] },
    { range: "~r3-end", pages: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
    { range: "1-3~1-end", pages: [] },
    { range: "10-end~end", pages: [10, 11] },
    { range: "1-3~rend", pages: [2, 3] },
  ])("selects $range", ({ range, pages }) => {
    expect(parsePdftkRangeToken(range, new Map([["A", { pageCount: 12 }]]), "A")
      .map(page => page.pageNumber)).toEqual(pages);
  });

  it("preserves handles, parity, and rotation", () => {
    expect(parsePdftkRangeToken("B~3-5eveneast", new Map([
      ["A", { pageCount: 2 }], ["B", { pageCount: 12 }],
    ]), "A")).toEqual([2, 6, 8, 10, 12].map(pageNumber => ({
      handle: "B", pageNumber, rotation: { kind: "absolute", degrees: 90 },
    })));
  });

  it.each(cases)("cat $range preserves the expected PDF pages through both APIs", async ({ range, pages }) => {
    const doc = PdfDocument.create();
    for (let page = 1; page <= 12; page++) doc.addPage().drawText(`Page ${page}`, { x: 20, y: 30 });
    const input = doc.save();
    const args = ["in.pdf", "cat", range, "output", "out.pdf"];
    const files = new Map([["in.pdf", input]]);
    expect((await runPdftkCli(args, files)).exitCode).toBe(0);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.pdf", input);
    const carrier = createCommandArguments(args);
    let stderr = "";
    const result = await createPdftkCommand().execute({
      command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: {},
      fs: fs, signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    expect(result.exitCode, stderr).toBe(0);
    for (const bytes of [files.get("out.pdf")!, await readFuseFile(fs, "/out.pdf")]) {
      const output = PdfDocument.load(bytes);
      expect(output.getPages().map(page => page.extractText().trim())).toEqual(pages.map(page => `Page ${page}`));
    }
  });
});
