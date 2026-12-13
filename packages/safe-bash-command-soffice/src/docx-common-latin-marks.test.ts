import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
import reference from "./fixtures/docx-common-latin-marks/wasm.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
// Actual LibreOffice WASM 24.8.8.0.0, @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Recorded "After"
// glyph origins use top-down PDF coordinates; source DOCX files are unchanged.
for (const route of ["command", "file", "async", "sync"] as const) test(`common Latin accents match WASM and NFC controls through ${route}`, async () => {
  const outputs = new Map<string, number[][]>();
  // Exercise the full semantic matrix once; other entry points retain a paired smoke check.
  for (const expected of route === "sync" ? reference : reference.filter(item => item.name.startsWith("diaeresis-"))) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-common-latin-marks/${expected.name}.docx`, import.meta.url)));
    const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    try {
      const result = route === "command" ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})
        : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
          : route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, `${expected.name}: ${"stderr" in result ? result.stderr : stderr}`);
      const pdf = PdfDocument.load(route === "command" || route === "file" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
      const text = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text))).join("\n");
      assert.equal(text, expected.text, expected.name);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const after = glyphs.findIndex(g => g.unicode === "A");
      for (let i = 0; i < 5; i++) {
        const glyph = glyphs[after + i]!, recorded = expected.after[i]!;
        assert.equal(glyph.unicode, recorded[0]);
        assert.ok(Math.abs(glyph.matrix[4] - Number(recorded[1])) < 0.15, `${expected.name}: following x`);
        assert.ok(Math.abs(glyph.baselineY - (792 - Number(recorded[2]))) < 0.03, `${expected.name}: following baseline`);
        assert.equal(glyph.fontSize, recorded[3]);
      }
      const geometry = glyphs.map(g => [g.charCode, g.fontSize, ...g.matrix, g.advanceWidth]);
      const pair = expected.name.slice(0, expected.name.lastIndexOf("-"));
      if (outputs.has(pair)) {
        const control = outputs.get(pair)!;
        assert.equal(geometry.length, control.length);
        // Unshaped body text truncates PDF widths; shaping keeps precise hmtx
        // advances. Each preceding glyph contributes less than one PDF unit.
        let paintRounding = 0;
        for (let i = 0; i < geometry.length; i++) {
          for (let j = 0; j < geometry[i]!.length; j++)
            assert.ok(Math.abs(geometry[i]![j]! - control[i]![j]!) < (j === 6 ? Math.max(0.025, paintRounding) : 0.025), `${pair}/${i}/${j}: composed/decomposed glyph placement`);
          paintRounding += glyphs[i]!.fontSize / 1000;
        }
      }
      else outputs.set(pair, geometry);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual(files.get("/input.docx"), original);
    } finally {await fs.destroy();}
  }
});

test("uncomposed Latin diaeresis attaches without advance and preserves byte offsets", () => {
  const text = "q\u0308 After", length = new TextEncoder().encode(text).length;
  assert.equal(text.normalize("NFC"), text, "this cluster has no precomposed scalar");
  const shaped = docxBidiText(text, [{start: 0, length, bold: false, italic: false, fontFamily: "Arial", size: 12}], false, new AbortController().signal);
  assert.ok(shaped);
  const line = shaped.line(0, length), [base, mark] = line.glyphs;
  assert.equal(line.text, text);
  assert.equal(mark!.unicode, "\u0308");
  assert.equal(mark!.advance, 0);
  assert.ok(mark!.x >= base!.x && mark!.x < base!.x + base!.advance);
  assert.equal(shaped.widthAt(1), 0);
  assert.equal(shaped.widthAt(2), 0);
  assert.equal(shaped.line(4, length).text, "After");
  let width = 0;
  for (let byte = 0; byte < length; byte++) width += shaped.widthAt(byte);
  assert.ok(Math.abs(width - line.width) < 1e-8);
});
