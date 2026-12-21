import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-justification-budget/reference.json" with {type: "json"};

async function convert(mode: "command" | "sync", name: keyof typeof reference) {
  const expected = reference[name];
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-justification-budget/${name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => Math.abs(g.color.b - 0xa3 / 255) < 0.001);
    assert.equal(glyphs.length, expected.glyphs.length);
    return glyphs;
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No reference runtime in tests.
// The 192.1pt Courier/Times boundary and adjacent widths isolate Writer's
// integer glue budget from the cumulative glyph-position grid.
for (const mode of ["command", "sync"] as const) {
  const proportional = (name: string) => name.startsWith("body-Times-New-Roman") && name.endsWith("both");
  for (const name of Object.keys(reference) as (keyof typeof reference)[]) {
    if (proportional(name)) continue;
    it(`${mode} uses the Writer justification budget: ${name}`, async () => {
      const expected = reference[name], glyphs = await convert(mode, name);
      glyphs.forEach((glyph, index) => {
        const [text, x, top, font, size] = expected.glyphs[index]!;
        assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize], [text, font, size]);
        assert.ok(Math.abs(792 - glyph.baselineY - Number(top)) < 0.001, `glyph ${index} baseline`);
        assert.ok(Math.abs(glyph.matrix[4] - Number(x)) < 0.001, `glyph ${index} X: ${glyph.matrix[4]} vs ${x}`);
      });
    });
  }
  it(`${mode} preserves the Times body budget across adjacent widths`, async () => {
    const names = (Object.keys(reference) as (keyof typeof reference)[]).filter(proportional);
    const controlName = "body-Times-New-Roman-aa-both";
    const control = await convert(mode, controlName);
    for (const name of names) {
      const expected = reference[name], glyphs = name === controlName ? control : await convert(mode, name);
      glyphs.forEach((glyph, index) => {
        const [text, x, top, font, size] = expected.glyphs[index]!;
        assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize], [text, font, size]);
        assert.ok(Math.abs(792 - glyph.baselineY - Number(top)) < 0.001, `glyph ${index} baseline`);
        // The first gap isolates the budget. Later glyphs have a separate
        // proportional painting residual, shared by all four widths.
        if (index <= 4 || index >= glyphs.length - 4)
          assert.ok(Math.abs(glyph.matrix[4] - Number(x)) < 0.001, `${name} glyph ${index} X`);
        const change = glyph.matrix[4] - control[index]!.matrix[4];
        const expectedChange = Number(x) - Number(reference[controlName].glyphs[index]![1]);
        assert.ok(Math.abs(change - expectedChange) < 0.001, `${name} glyph ${index} budget change`);
      });
    }
  });
}
