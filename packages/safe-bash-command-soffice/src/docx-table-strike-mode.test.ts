import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Recorded LibreOffice WASM 24.8.8.0, converter 2.7.2: all 24 precedence
// cases are pixel-identical to one of these three direct-format controls.
const cases: [string, number][] = [["control-plain", 0], ["control-single", 1], ["control-double", 2]];
for (const table of ["strike", "dstrike"])
  for (const stronger of ["strike", "dstrike"])
    for (const enabled of [0, 1])
      for (const placement of ["direct", "paragraph", "character"])
        cases.push([`${table}-${stronger}${enabled}-${placement}`, enabled * (stronger === "dstrike" ? 2 : 1)]);

for (const route of ["command", "sync", "file", "async"] as const)
it(`replaces the table strike mode with stronger formatting (${route})`, async t => {
  // Command/sync cover the two implementations; file/async exercise their wrappers.
  for (const [name, strokes] of route === "command" || route === "sync" ? cases : [
    ["strike-dstrike0-character", 0], ["dstrike-strike1-paragraph", 1], ["strike-dstrike1-direct", 2]
  ] as const) await t.test(name, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-strike-mode/${name}.docx`, import.meta.url)));
    const pdf = await convert(input, route);
    assert.equal(pdf.pageCount, 1);
    const {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
    assert.equal(glyphs.map(g => g.unicode).join(""), "Mix Ab12".repeat(8));
    const origins = [95.1, 105.096, 107.76, 113.76, 117.084, 125.076, 131.748, 138.42];
    glyphs.forEach((glyph, i) => {
      const cell = Math.floor(i / 8);
      assert.equal(glyph.fontSize, 12);
      assert.equal(glyph.fontName, "LiberationSans");
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
      assert.ok(Math.abs(glyph.matrix[4] - origins[i % 8]! - cell % 2 * 120) < 0.11);
      assert.ok(Math.abs(glyph.baselineY - (703.75 - Math.floor(cell / 2) * 30)) < 0.001);
    });
    assert.equal(paths.length, strokes * 8);
    paths.forEach((path, i) => {
      const cell = Math.floor(i / strokes), first = glyphs[cell * 8]!, last = glyphs[cell * 8 + 7]!;
      assert.equal(path.strokeWidth, strokes === 1 ? 0.6 : 0.4);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
      const points = path.segments.filter(p => p.kind === "move" || p.kind === "line");
      assert.equal(points.length, 2);
      assert.ok(Math.abs(points[0]!.x + 0.1 - first.matrix[4]) < 0.001);
      // Raw decoration widths and integer PDF glyph advances can differ by one twip.
      assert.ok(Math.abs(points[1]!.x + 0.1 - last.matrix[4] - last.advanceWidth) < 0.051, `endpoint ${points[1]!.x}, glyph end ${last.matrix[4] + last.advanceWidth}`);
      const offset = strokes === 1 ? 3.1 : [3.5, 2.2][i % 2]!;
      assert.ok(points.every(p => Math.abs(p.y - first.baselineY - offset) < 0.001));
    });
  });
});
