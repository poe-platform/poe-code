import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, parsePdftkRangeToken, runPdftkCli, runPdftkCliSync } from "./index.js";

const invalidRanges = ["1-2,4", "1x", "B1", "B", "Bend", "AB1", "1-2junk", "r2x", "1-", "-2", "1--2", "1.5", "1evenodd", "1evenrightodd", "garbagenorth"];

it.each(invalidRanges)("rejects the entire malformed or unknown-handle range %s", token => {
  expect(() => parsePdftkRangeToken(token, new Map([["A", { pageCount: 5 }]]), "A")).toThrow(token);
});

for (const operation of ["cat", "shuffle", "rotate"]) {
  it.each(["1-2,4", "1x", "B1"])(`${operation} rejects %s without creating or replacing output`, async token => {
    const doc = PdfDocument.create();
    for (let page = 0; page < 5; page++) doc.addPage();
    const input = doc.save();
    for (const existing of [false, true]) {
      const files = new Map([["a.pdf", input]]);
      if (existing) files.set("out.pdf", input);
      const argv = ["A=a.pdf", operation, "1east", token, "output", "out.pdf"];
      for (const run of [runPdftkCli, runPdftkCliSync]) {
        const result = await run(argv, files);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain(token);
        expect(result.stdout).toBe("");
        expect(result.stdoutBytes).toBeUndefined();
        expect(files.get("out.pdf")).toEqual(existing ? input : undefined);
      }
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch");
      await writeFuseFile(fs, "/a.pdf", input);
      if (existing) await writeFuseFile(fs, "/out.pdf", input);
      const carrier = createCommandArguments(argv);
      let stderr = "", outputBytes = 0;
      const result = await createPdftkCommand().execute({
        command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { outputBytes += bytes.length; } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      expect(result.exitCode).toBe(1);
      expect(stderr).toContain(token);
      expect(outputBytes).toBe(0);
      expect((await readFuseDirectory(fs, "/")).some(entry => new TextDecoder().decode(entry.name) === "out.pdf")).toBe(existing);
      if (existing) expect(await readFuseFile(fs, "/out.pdf")).toEqual(input);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    }
  });
}

it.each([
  ["1-endeven", [2, 4], undefined],
  ["1east", [1], { kind: "absolute", degrees: 90 }],
  ["A1", [1], undefined],
  ["B2-end", [2, 3, 4, 5], undefined],
  ["r2-r1", [4, 5], undefined],
  ["end-1odd", [5, 3, 1], undefined],
  ["1-endeastodd", [1, 3, 5], { kind: "absolute", degrees: 90 }],
] as const)("preserves valid range %s", (token, pages, rotation) => {
  const handles = new Map([["A", { pageCount: 5 }], ["B", { pageCount: 5 }]]);
  expect(parsePdftkRangeToken(token, handles, "A")).toEqual(pages.map(pageNumber => ({
    handle: token.startsWith("B") ? "B" : "A", pageNumber, rotation,
  })));
});
