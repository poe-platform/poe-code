import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosNumber, dictGet, dictSet } from "../packages/pdf-ast/src/index.js";

const commandUrl = new URL("../packages/safe-bash-command-pdftk/src/index.ts", import.meta.url);
const { createCommandArguments } = await import(join(dirname(findPackageJSON("safe-bash-contracts", commandUrl)!), "dist/index.js"));
const dependency = findPackageJSON("@poe-code/pdf-ast", commandUrl)!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createPdftkCommand, runPdftkCliSync } = await import("../packages/safe-bash-command-pdftk/src/index.js");
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../packages/pdf-ast/src/fixtures/comb-dividers/${name}.pdf`, import.meta.url)));

// Recorded PDFtk-java 3.3.3: pdftk input.pdf fill_form values.xfdf output native.pdf flatten.
// MuPDF's decoded appearance has lines (30,.5)-(30,29.5) and (60,.5)-(60,29.5).
// Compare page geometry independently of text placement (a separate concern).
function dividers(document: PdfDocument) {
  return document.getPage(0).evaluateDisplayList().paths.flatMap(path => {
    if (!path.strokeColor || path.segments.length > 4) return [];
    return path.segments.flatMap((segment, i) => {
      const end = path.segments[i + 1];
      return segment.kind === "move" && end?.kind === "line" ? [{
        from: [segment.x, segment.y], to: [end.x, end.y],
        width: path.strokeWidth, color: path.strokeColor,
      }] : [];
    });
  });
}

for (const route of ["command", "sync"]) for (const mode of ["comb", "plain", "borderless"]) it.each([false, true])(`keeps native comb dividers through fill_form (${route}, ${mode}, flatten=%s)`, async flatten => {
  let input = fixture("input");
  if (mode !== "comb") {
    const document = PdfDocument.load(input);
    const widget = document.cos.resolveDict(document.cos.resolveArray(dictGet(document.getPage(0).pageDict, "Annots"))!.items[0])!;
    dictSet(widget, mode === "plain" ? "Ff" : "Border", mode === "plain" ? cosNumber(0) : cosArray([0, 0, 0].map(value => cosNumber(value))));
    input = document.save();
  }
  const native = PdfDocument.load(fixture("pdftk-3.3.3"));
  const expected = dividers(native);
  expect(expected).toEqual([
    { from: [50, 100.5], to: [50, 129.5], width: 1, color: { r: 0, g: 0, b: 0 } },
    { from: [80, 100.5], to: [80, 129.5], width: 1, color: { r: 0, g: 0, b: 0 } },
  ]);
  const data = new TextEncoder().encode('<xfdf><fields><field name="comb"><value>123</value></field><field name="plain"><value>Springfield</value></field></fields></xfdf>');
  const args = ["in.pdf", "fill_form", "values.xfdf", "output", "out.pdf", ...(flatten ? ["flatten"] : [])];
  let output: Uint8Array;
  if (route === "sync") {
    const files = new Map([["in.pdf", input], ["values.xfdf", data]]);
    const result = runPdftkCliSync(args, files); expect(result.exitCode, result.stderr).toBe(0);
    output = files.get("out.pdf")!;
    expect(files.get("in.pdf")).toEqual(input); expect(files.get("values.xfdf")).toEqual(data);
  } else {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/values.xfdf", data);
    try {
      const carrier = createCommandArguments(args); let stderr = "";
      const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier,
        cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      expect(result.exitCode, stderr).toBe(0);
      output = await readFuseFile(fs, "/out.pdf");
      expect(await readFuseFile(fs, "/in.pdf")).toEqual(input); expect(await readFuseFile(fs, "/values.xfdf")).toEqual(data);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } finally { await fs.destroy(); }
  }
  const filled = PdfDocument.load(output);
  expect(dividers(filled)).toEqual(mode === "comb" ? expected : []);
  expect(filled.getFormFields()).toHaveLength(flatten ? 0 : 2);
  const digits = filled.getPage(0).evaluateDisplayList().glyphs.filter(glyph => "123".includes(glyph.unicode));
  expect(digits.map(glyph => glyph.unicode)).toEqual(["1", "2", "3"]);
  if (mode !== "plain") for (const [index, glyph] of digits.entries()) {
    expect(glyph.matrix[4]).toBeCloseTo(32.22 + index * 30, 2);
  }
});
