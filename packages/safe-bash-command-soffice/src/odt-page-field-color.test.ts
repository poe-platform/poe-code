import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";
import {rtfTextSteps} from "./rtf-text.js";
import reference from "./fixtures/odt-page-field-color/expected.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attribute = (node: XmlElement, name: string) => node.attributes.find(attr => attr.localName === name)?.value;
const characters = (runs: (string | number)[][]) => runs.flatMap(([text, color]) => [...String(text)].filter(char => char.trim()).map(char => [char, color]));
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}

// Source fixtures and per-character colors are recorded from LibreOffice WASM.
// Compare paint independently of the unrelated font/geometry differences.
for (const row of reference.cases) for (const format of row.formats) it(`preserves live field color and surrounding runs: ${row.name} to ${format}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-page-field-color/${row.name}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), row.sha256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.odt", `input.${format}`].sort());
    const output = await readFuseFile(fs, `/input.${format}`);
    if (format === "pdf") {
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 3);
      for (let index = 0; index < 3; index++) {
        const page = pdf.getPage(index), glyphs = page.evaluateDisplayList().glyphs;
        assert.ok(page.extractText().includes(`BODY ${index + 1}`));
        for (const kind of ["header", "footer"] as const) {
          const recorded = row.pages[index]!;
          const expected = kind === "footer" ? recorded.footer : "header" in recorded ? recorded.header : undefined;
          if (!expected) continue;
          const actual = glyphs.filter(glyph => (kind === "header" ? glyph.baselineY > 720 : glyph.baselineY < 100) && glyph.unicode.trim());
          assert.deepEqual(actual.map(glyph => [glyph.unicode, Math.round(glyph.color.r * 255) * 65536 + Math.round(glyph.color.g * 255) * 256 + Math.round(glyph.color.b * 255)]), characters(expected), `${kind}, page ${index + 1}`);
        }
      }
    } else if (format === "docx") {
      const parts = readZipArchiveEntries(output);
      for (const kind of ["header", "footer"] as const) {
        const recorded = row.pages[0]!;
        const expected = kind === "footer" ? recorded.footer : "header" in recorded ? recorded.header : undefined;
        if (!expected) continue;
        const root = parseXml(decode(parts.get(`word/${kind}1.xml`)));
        const nodes = [...elements(root)], fields = nodes.filter(node => node.localName === "fldSimple");
        assert.equal(fields.length, Number(row.live));
        for (const field of fields) {
          assert.equal(attribute(field, "instr")?.trim(), row.field);
          assert.equal(attribute(field, "dirty"), "true");
          assert.ok([...elements(field)].filter(node => node.localName === "t").every(node => !node.text), "field stays live without stale digits");
        }
        const actual = nodes.filter(node => node.localName === "r").flatMap(run => {
          const color = run.children.find(node => node.localName === "rPr")?.children.find(node => node.localName === "color");
          const field = fields.find(node => node.children.includes(run));
          const text = field ? row.field === "NUMPAGES" ? "3" : "1" : run.children.filter(node => node.localName === "t").map(node => node.text).join("");
          return characters([[text, parseInt(color ? attribute(color, "val")! : "000000", 16)]]);
        });
        assert.deepEqual(actual, characters(expected), kind);
      }
    } else {
      const text = decode(output);
      assert.equal(text.includes(`\\fldinst ${row.field}`), row.live);
      const parser = rtfTextSteps(output.length), groups = new Map<number, number>(), colors = new Map<number, number>();
      const actual: (string | number)[][] = [];
      let step = parser.next();
      while (!step.done) {
        const event = step.value;
        let value: number | undefined;
        if (event.kind === "read") value = output[event.position];
        else if (event.kind === "group-write") groups.set(event.index, event.value);
        else if (event.kind === "group-read") value = groups.get(event.index);
        else if (event.kind === "color-write") colors.set(event.index, event.value);
        else if (event.kind === "color-read") value = colors.get(event.index);
        else if (event.kind === "text") actual.push([event.value, event.color]);
        step = parser.next(value);
      }
      // Editable RTF uses an initial result of 1; the live instruction recalculates it.
      const expected = row.pages[0]!.footer!.map(([text, color]) => [row.live && row.field === "NUMPAGES" ? String(text).replace("3", "1") : text!, color!]);
      assert.deepEqual(characters(actual), characters([...expected, ["BODY 1BODY 2BODY 3", 0]]));
    }
  } finally {await fs.destroy();}
});
