import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { docxBidiText } from "./docx-bidi.js";
import reference from "./fixtures/docx-ruby-wrap/reference.json" with { type: "json" };

it("charges only the candidate ruby's precise width across repeated completed portions", () => {
  const text = Array(100).fill("hintBase").join(" ");
  const styles = Array.from({length: 100}, (_, id) => [
    {start: id * 9, length: 4, size: 6, fontFamily: "Arial", bold: false, italic: false, ruby: {id, annotation: true, alignment: "center"}},
    {start: id * 9 + 4, length: 4, size: 12, fontFamily: "Arial", bold: false, italic: false, ruby: {id, annotation: false, alignment: "center"}},
    {start: id * 9 + 8, length: 1, size: 12, fontFamily: "Arial", bold: false, italic: false}
  ] as const).flat();
  const shaped = docxBidiText(text, styles, false, new AbortController().signal)!;
  let width = 0;
  for (let byte = 0; byte < text.length; byte++) {
    width += shaped.widthAt(byte);
    if (byte % 9 === 7) {
      // Recorded base origins advance 30.70pt. The final Base still needs
      // its 27.3515625pt font advance, not the completed 27.35pt portion.
      assert.ok(Math.abs(width - (Math.floor(byte / 9) * 30.7 + 27.3515625)) < 0.000001);
    }
  }
  assert.ok(Math.abs(shaped.line(0, text.length).width - (99 * 30.7 + 27.35)) < 0.000001);
});

for (const route of ["command", "sync", "file", "async"] as const)
for (const sample of reference.cases) {
  if ((route === "file" || route === "async") && sample.name !== "ruby-wrap-eleven-ruby-6072-center") continue;
  it(`matches recorded ruby wrapping: ${sample.name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-ruby-wrap/${sample.name}.docx`, import.meta.url)));
    const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSha256);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
        : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.deepEqual(input, original);
      assert.deepEqual(files.get("/input.docx"), original);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      if (route === "command" || route === "file") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
      const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(glyph => glyph.unicode.trim());
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), sample.text);
      const bases = glyphs.filter(glyph => glyph.unicode === "B"), hints = glyphs.filter(glyph => glyph.unicode === "h");
      // Count words on each baseline independently of proportional line leading.
      const lines = (ys: number[]) => [...new Set(ys)].map(y => ys.filter(value => value === y).length);
      assert.deepEqual(lines(bases.map(glyph => glyph.baselineY)), lines(sample.bases.map(glyph => glyph.y)));
      assert.equal(hints.length, sample.hints.length);
      for (const [index, base] of bases.entries()) {
        assert.equal(base.fontSize, 12);
        assert.ok(Math.abs(base.matrix[4] - sample.bases[index]!.x) < 0.03, `base ${index} x: ${base.matrix[4]} vs ${sample.bases[index]!.x}`);
        if (hints.length) {
          const hint = hints[index]!;
          assert.equal(hint.fontSize, 6);
          assert.ok(hint.baselineY > base.baselineY);
          assert.ok(Math.abs(hint.matrix[4] - sample.hints[index]!.x) < 0.03, `hint ${index} x: ${hint.matrix[4]} vs ${sample.hints[index]!.x}`);
        }
      }
    } finally { await fs.destroy(); }
  });
}
