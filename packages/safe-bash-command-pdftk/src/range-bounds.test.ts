import { mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { describe, expect, it } from "vitest";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, parsePdftkRangeToken, runPdftkCli, runPdftkCliSync } from "./index.js";

const document = PdfDocument.create();
for (let page = 1; page <= 5; page++) document.addPage().drawText(`Page ${page}`, { x: 20, y: 30 });
const input = document.save();
const invalidRanges = [
  { token: "6", endpoint: "start" },
  { token: "1-9", endpoint: "end" },
  { token: "r6", endpoint: "start" },
  { token: "r1-r6", endpoint: "end" },
  { token: "9-1", endpoint: "start" },
  { token: "1-r6", endpoint: "end" },
  { token: "A6odd", endpoint: "start" },
  { token: "A1-9east", endpoint: "end" },
];

for (const operation of ["cat", "shuffle", "rotate"]) {
  describe(operation, () => {
    for (const run of [runPdftkCli, runPdftkCliSync]) {
      it.each(invalidRanges)(`${run.name} rejects $token`, async ({ token, endpoint }) => {
        const files = new Map([["in.pdf", input]]);
        const result = await run(["A=in.pdf", operation, "1", token, "output", "out.pdf"], files);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain(`Range ${endpoint} page number exceeds size of PDF`);
        expect(result.stderr).toContain("input PDF has: 5 pages.");
        expect(result.stdout).toBe("");
        expect(result.stdoutBytes).toBeUndefined();
        expect(files.has("out.pdf")).toBe(false);
        expect(files.get("in.pdf")).toEqual(input);
      });
    }

    it.each(invalidRanges)("command rejects $token without output", async ({ token, endpoint }) => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch");
      await writeFuseFile(fs, "/in.pdf", input);
      const args = createCommandArguments(["A=in.pdf", operation, "1", token, "output", "out.pdf"]);
      let stderr = "", stdout = "";
      const result = await createPdftkCommand().execute({
        command: "pdftk", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      expect(result.exitCode).toBe(1);
      expect(stderr).toContain(`Range ${endpoint} page number exceeds size of PDF`);
      expect(stderr).toContain("input PDF has: 5 pages.");
      expect(stdout).toBe("");
      await expect(statFusePath(fs, "/out.pdf")).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    });
  });
}

it.each(["out.pdf", "-"])("preserves existing output and emits no bytes for output %s", async target => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", input);
  await writeFuseFile(fs, "/out.pdf", Uint8Array.of(7));
  const args = createCommandArguments(["in.pdf", "cat", "1", "6", "output", target]);
  let written = 0;
  const result = await createPdftkCommand().execute({
    command: "pdftk", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { written += bytes.length; } }, stderr: { async write() {} },
  });
  expect(result.exitCode).toBe(1);
  expect(written).toBe(0);
  expect(await readFuseFile(fs, "/out.pdf")).toEqual(Uint8Array.of(7));
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("validates against the selected input handle", () => {
  const handles = new Map([["A", { pageCount: 5 }], ["B", { pageCount: 2 }]]);
  expect(() => parsePdftkRangeToken("B3", handles, "A")).toThrow("input PDF has: 2 pages.");
  expect(parsePdftkRangeToken("A3", handles, "B")[0]?.pageNumber).toBe(3);
});

it.each([
  { token: "3-1", pages: [3, 2, 1] },
  { token: "r3-r1", pages: [3, 4, 5] },
  { token: "1-endodd", pages: [1, 3, 5] },
  { token: "1-endeven", pages: [2, 4] },
  { token: "5", pages: [5] },
  { token: "r5", pages: [1] },
  { token: "end-rend", pages: [5, 4, 3, 2, 1] },
])("preserves valid $token selection", ({ token, pages }) => {
  expect(parsePdftkRangeToken(token, new Map([["A", { pageCount: 5 }]]), "A").map(page => page.pageNumber)).toEqual(pages);
});
