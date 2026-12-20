import { expect, it } from "vitest";
import { PdfDocument, cosNumber, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftocairoCommand, runPdftocairoCli, runPdftocairoCliSync } from "./index.js";

for (const mode of ["buffered", "sync", "retained"]) {
  it.each(mode === "sync" ? [2] : [1, 2, 0.5])(`preserves physical artwork on point-sized PDF paper (${mode}), UserUnit=%s`, async unit => {
    const doc = PdfDocument.create();
    const page = doc.addPage([200 / unit, 320 / unit]);
    dictSet(page.pageDict, "UserUnit", cosNumber(unit));
    page.setRawContentStream(`1 0 0 rg ${20 / unit} ${40 / unit} ${60 / unit} ${80 / unit} re f 0 1 0 rg ${40 / unit} ${200 / unit} ${80 / unit} ${60 / unit} re f`);
    const input = doc.save(), keep = new TextEncoder().encode("KEEP");
    const args = ["-pdf", "-paperw", "300", "-paperh", "400", "in.pdf", "out.pdf"];
    let output: Uint8Array;
    if (mode === "retained") {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/in.pdf", input);
      await writeFuseFile(fs, "/keep", keep);
      const argumentValues = createCommandArguments(args);
      let stdout = "", stderr = "";
      const result = await createPdftocairoCommand().execute({
        command: "pdftocairo", args: argumentValues.args, argumentValues,
        cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        signal: new AbortController().signal,
      });
      expect({ ...result, stdout, stderr }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
      expect(await readFuseFile(fs, "/keep")).toEqual(keep);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      output = await readFuseFile(fs, "/out.pdf");
    } else {
      const files = new Map([["in.pdf", input], ["keep", keep]]);
      expect(await (mode === "sync" ? runPdftocairoCliSync : runPdftocairoCli)(args, files))
        .toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect(files.get("in.pdf")).toEqual(input);
      expect(files.get("keep")).toEqual(keep);
      output = files.get("out.pdf")!;
    }
    const result = PdfDocument.load(output).getPage(0);
    const bitmap = result.renderToBitmap({ scale: 1 });
    expect([bitmap.width, bitmap.height]).toEqual([300, 400]);
    // Analytical physical bounds at 72 DPI; Poppler ignores source UserUnit.
    const bounds = [[70, 240, 130, 320], [90, 100, 170, 160]] as const;
    const expected = new Uint8Array(300 * 400 * 4).fill(255);
    for (const [i, [left, top, right, bottom]] of bounds.entries()) {
      for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
        expected.set(i === 0 ? [255, 0, 0, 255] : [0, 255, 0, 255], (y * 300 + x) * 4);
      }
    }
    expect(bitmap.data.length).toBe(expected.length);
    expect(bitmap.data.findIndex((value, index) => value !== expected[index])).toBe(-1);
  });
}
