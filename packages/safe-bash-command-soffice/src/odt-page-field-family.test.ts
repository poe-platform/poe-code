import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-page-field-family.json" with {type: "json"};

async function convert(input: Uint8Array, format: string, source = "odt") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/input.${source}`, input);
    const args = ["--headless", "--convert-to", format, "--outdir", "/output", `/input.${source}`];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = source === "odt" ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})
      : await runSofficeFileCli(args, {filesystem: fs, ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, `/input.${source}`), input);
    return await readFuseFile(fs, `/output/input.${format}`);
  } finally {await fs.destroy();}
}

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}

for (const sample of reference.cases) for (const format of sample.formats) {
  it(`preserves recorded page-field font families: ${sample.name} to ${format}`, async () => {
    const input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    const output = await convert(input, format);
    if (format === "docx") {
      let stories = 0;
      for (const [name, bytes] of readZipArchiveEntries(output)) {
        if (!name.startsWith("word/header") && !name.startsWith("word/footer")) continue;
        stories++;
        const nodes = [...elements(parseXml(new TextDecoder().decode(bytes)))];
        const expected = sample.pages[0]!.stories.find(story => story[0]!.text.startsWith(name.startsWith("word/header") ? "HDR" : "FTR"))!;
        const expectedGlyphs = expected.flatMap(span => Array.from(span.text, char => [char, span.font]));
        const fields = nodes.filter(node => node.localName === "fldSimple");
        assert.equal(fields.length, sample.field ? 1 : 0);
        for (const field of fields) {
          assert.equal(field.attributes.find(attribute => attribute.localName === "instr")!.value.trim(), sample.field);
        }
        const glyphs: string[][] = [];
        for (const run of nodes.filter(node => node.localName === "r")) {
          const contents = [...elements(run)];
          const fonts = contents.find(node => node.localName === "rFonts");
          const font = fonts?.attributes.find(attribute => attribute.localName === "ascii")?.value;
          assert.equal(fonts?.attributes.find(attribute => attribute.localName === "hAnsi")?.value, font);
          const family = font === "Courier New" ? "LiberationMono" : font === "Arial" ? "LiberationSans" : font;
          assert.ok(family, "every result run retains its family");
          const text = fields.some(field => field.children.includes(run)) ? sample.field === "NUMPAGES" ? "3" : "1" : contents.filter(node => node.localName === "t").map(node => node.text).join("");
          glyphs.push(...Array.from(text, char => [char, family]));
        }
        assert.deepEqual(glyphs, expectedGlyphs);
      }
      assert.equal(stories, sample.pages[0]!.stories.length);
      return;
    }
    if (format === "rtf") {
      const rtf = new TextDecoder().decode(output);
      assert.equal(rtf.includes(`\\fldinst ${sample.field}`), Boolean(sample.field));
    }
    const pdf = PdfDocument.load(format === "pdf" ? output : await convert(output, "pdf", format));
    assert.equal(pdf.pageCount, sample.pages.length);
    for (const [index, expected] of sample.pages.entries()) {
      const page = pdf.getPage(index);
      assert.deepEqual([page.width, page.height], expected.size);
      assert.ok(page.extractText().includes(`BODY ${index + 1}`));
      const glyphs = page.evaluateDisplayList().glyphs.filter(glyph => glyph.unicode.trim());
      const text = glyphs.map(glyph => glyph.unicode).join("");
      for (const story of expected.stories) {
        const expectedGlyphs = story.flatMap(span => Array.from(span.text).filter(char => char.trim()).map(char => [char, span.font]));
        const start = text.indexOf(expectedGlyphs.map(([char]) => char).join(""));
        assert.ok(start >= 0, `story in ${text}`);
        // PDF base-14 sans is Arial-compatible; family selection is the contract.
        assert.deepEqual(glyphs.slice(start, start + expectedGlyphs.length).map(glyph => [glyph.unicode, glyph.fontName === "Helvetica" ? "LiberationSans" : glyph.fontName]), expectedGlyphs);
      }
    }
  });
}
