import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {Shell} from "../../src/shell/index.js";
import {createMemoryFuseFileSystem} from "../../src/fs/memory/index.js";
import {createStoredZipArchive, runSofficeCliSync, sofficeCommands} from "../../src/commands/soffice/index.js";

for (const kind of ["footnote", "endnote"] as const)
for (const route of ["shell", "sync"] as const)
for (const strike of [true, false])
test(`bundled soffice applies ${kind} dedicated anchor strike ${strike} (${route})`, async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body><w:p><w:r><w:t>Body</w:t></w:r><w:r><w:rPr><w:strike w:val="${Number(!strike)}"/></w:rPr><w:${kind}Reference w:id="1"/></w:r><w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>`,
    "word/styles.xml": `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Dedicated"><w:name w:val="${kind} reference"/><w:rPr><w:strike w:val="${Number(strike)}"/></w:rPr></w:style></w:styles>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s ${ns}><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r><w:r><w:t>NOTE</w:t></w:r></w:p></w:${kind}></w:${kind}s>`
  }).map(([name, value]) => [name, new TextEncoder().encode(value)])));
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const fs = createMemoryFuseFileSystem(), shell = new Shell({fs}).use(sofficeCommands());
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "shell" ? await shell.exec("soffice --headless --convert-to pdf /input.docx")
      : runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = route === "shell" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!;
    const page = PdfDocument.load(output).getPage(0).evaluateDisplayList(), glyphs = page.glyphs;
    const marker = kind === "footnote" ? "1" : "i";
    assert.equal(glyphs.map(g => g.unicode).join(""), `Body${marker}After${marker}NOTE`);
    for (const index of [4, 10]) {
      const reference = glyphs[index]!, middle = reference.matrix[4] + reference.advanceWidth / 2;
      const strokes = page.paths.filter(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle
          && start.y === end.y && start.y > reference.baselineY && start.y < reference.baselineY + reference.fontSize / 2;
      });
      assert.equal(strokes.length, Number(strike));
      if (index === 10 && strike) {
        const [start, end] = strokes[0]!.segments;
        assert.ok(start?.kind === "move" && end?.kind === "line");
        assert.ok(Math.abs(start.x - reference.matrix[4]) < 0.00001, "generated label strike starts at its glyph paint origin");
        assert.ok(Math.abs(end.x - start.x - (kind === "footnote" ? 6.1 : 2.4)) < 0.00001, "generated label strike uses integer device width");
      }
    }
    assert.ok(glyphs.every(g => g.fontName === "LiberationSans"));
    assert.ok(glyphs.every(g => g.color.r === 0 && g.color.g === 0 && g.color.b === 0));
    assert.deepEqual(input, original);
    assert.deepEqual(route === "shell" ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx"), original);
  } finally {await shell.dispose(); await fs.destroy();}
});
