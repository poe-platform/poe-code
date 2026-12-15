import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../packages/pdf-ast/src/index.js";
import reference from "../packages/pdf-ast/src/fixtures/form-vertical/matrix.json";

const commandUrl = new URL("../packages/safe-bash-command-pdftk/src/index.ts", import.meta.url);
const { createCommandArguments } = await import(join(dirname(findPackageJSON("safe-bash-contracts", commandUrl)!), "dist/index.js"));
vi.doMock(join(dirname(findPackageJSON("@poe-code/pdf-ast", commandUrl)!), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createPdftkCommand, runPdftkCliSync } = await import("../packages/safe-bash-command-pdftk/src/index.js");

for (const route of ["retained command", "buffered"]) {
  it.each(["minimal", "matrix"])(`matches recorded PDFtk/MuPDF baselines through ${route} (%s)`, async fixture => {
    const input = new Uint8Array(readFileSync(new URL(`../packages/pdf-ast/src/fixtures/form-vertical/${fixture}.pdf`, import.meta.url)));
    const data = new Uint8Array(readFileSync(new URL(`../packages/pdf-ast/src/fixtures/form-vertical/${fixture}.xfdf`, import.meta.url)));
    const original = input.slice(), originalData = data.slice();
    const args = ["in.pdf", "fill_form", "data.xfdf", "output", "out.pdf", "flatten"];
    let output: Uint8Array;
    if (route === "buffered") {
      const files = new Map<string, Uint8Array>([["in.pdf", input], ["data.xfdf", data]]);
      const result = runPdftkCliSync(args, files);
      expect(result.exitCode, result.stderr).toBe(0);
      output = files.get("out.pdf")!;
      expect(files.get("in.pdf")).toEqual(original); expect(files.get("data.xfdf")).toEqual(originalData);
    } else {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
      await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/data.xfdf", data);
      const carrier = createCommandArguments(args); let stderr = "";
      const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier,
        cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      expect(result.exitCode, stderr).toBe(0);
      output = await readFuseFile(fs, "/out.pdf");
      expect(await readFuseFile(fs, "/in.pdf")).toEqual(original); expect(await readFuseFile(fs, "/data.xfdf")).toEqual(originalData);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    }
    const doc = PdfDocument.load(output), cases = fixture === "minimal" ? reference.cases.slice(0, 1) : reference.cases;
    expect(doc.getFormFields()).toEqual([]);
    expect(doc.getPageCount()).toBe(cases.length);
    for (const [page, expected] of cases.entries()) {
      const glyphs = doc.getPage(page).evaluateDisplayList().glyphs;
      for (const [field, text] of [["plain", "Springfield"], ["comb", "123"]] as const) {
        const actual = glyphs.filter(glyph => text.includes(glyph.unicode));
        expect(actual.map(glyph => glyph.unicode).join("")).toBe(text);
        for (const glyph of actual) {
          const baseline = expected.axis === "x" ? glyph.matrix[4] : glyph.baselineY;
          expect(Math.abs(baseline - expected.baselines[field]), `${JSON.stringify(expected)} ${field} ${glyph.unicode}`).toBeLessThanOrEqual(0.01);
        }
      }
    }
  });
}
