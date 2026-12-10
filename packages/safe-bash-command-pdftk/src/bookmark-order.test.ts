import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

// qpdf/qtest/qpdf/page-outlines.pdf at 534fa9a3c02378ea4725d9361dde16bf3d3d32.
// Eleven nested Unicode bookmarks whose destinations are deliberately out of order.
const input = new Uint8Array(readFileSync(new URL("../../../tests/fixtures/media/pdftk-page-outlines.pdf", import.meta.url)));

function bookmarks(bytes: Uint8Array): string[] {
  const result = runPdftkCliSync(["in.pdf", "dump_data_utf8"], new Map([["in.pdf", bytes]]));
  expect(result.exitCode).toBe(0);
  return result.stdout.split("\n").filter(line => line.startsWith("Bookmark"));
}

it.each(["async", "sync", "command"])("preserves complete bookmark trees through %s", async mode => {
  const original = bookmarks(input);
  expect(original.filter(line => line === "BookmarkBegin")).toHaveLength(11);
  const samePageInfo = original.map(line => line.startsWith("BookmarkPageNumber:") ? "BookmarkPageNumber: 1" : line);
  const setup = new Map([["in.pdf", input], ["info.txt", new TextEncoder().encode(samePageInfo.join("\n"))]]);
  expect(runPdftkCliSync(["in.pdf", "update_info_utf8", "info.txt", "output", "same.pdf"], setup).exitCode).toBe(0);

  for (const bytes of [input, setup.get("same.pdf")!]) {
    const expected = bookmarks(bytes);
    for (const { args, offsets } of [
      { args: ["in.pdf"], offsets: [0] },
      { args: ["in.pdf", "cat"], offsets: [0] },
      { args: ["A=in.pdf", "cat", "A"], offsets: [0] },
      { args: ["in.pdf", "other.pdf", "cat"], offsets: [0, 30] },
      { args: ["A=in.pdf", "B=other.pdf", "cat", "B", "A", "B"], offsets: [0, 30, 60] },
      { args: ["in.pdf", "cat", "31"], offsets: [] },
    ]) {
      const argv = [...args, "output", "out.pdf"];
      let output: Uint8Array | undefined;
      let exitCode: number;
      if (mode === "command") {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/in.pdf", bytes);
        await writeFuseFile(fs, "/other.pdf", bytes);
        const carrier = createCommandArguments(argv);
        const result = await createPdftkCommand().execute({
          command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: {}, fs: fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write() {} }, stderr: { async write() {} },
        });
        exitCode = result.exitCode;
        if ((await readFuseDirectory(fs, "/")).some(entry => new TextDecoder().decode(entry.name) === "out.pdf")) output = await readFuseFile(fs, "/out.pdf");
        expect(await readFuseFile(fs, "/in.pdf")).toEqual(bytes);
      } else {
        const files = new Map([["in.pdf", bytes], ["other.pdf", bytes]]);
        const result = await (mode === "sync" ? runPdftkCliSync : runPdftkCli)(argv, files);
        exitCode = result.exitCode;
        output = files.get("out.pdf");
        expect(files.get("in.pdf")).toEqual(bytes);
      }
      if (offsets.length === 0) {
        expect(exitCode).not.toBe(0);
        expect(output).toBeUndefined();
        continue;
      }
      expect(exitCode).toBe(0);
      expect(PdfDocument.load(output!).pageCount).toBe(30 * offsets.length);
      expect(bookmarks(output!), argv.join(" ")).toEqual(offsets.flatMap(offset => expected.map(line =>
        line.startsWith("BookmarkPageNumber:") ? `BookmarkPageNumber: ${Number(line.split(": ")[1]) + offset}` : line,
      )));
    }
  }
});
