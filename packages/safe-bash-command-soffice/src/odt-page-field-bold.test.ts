import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {tokenizeRtf} from "safe-bash-command-unrtf";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";
import recorded from "./fixtures/odt-page-field-bold/expected.json" with {type: "json"};

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;

async function convert(input: Uint8Array, format: string) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}

async function rtfFooter(bytes: Uint8Array) {
  let state = {footer: false, bold: false, instruction: false, result: false};
  const stack: typeof state[] = [], glyphs: [string, boolean][] = [];
  let instruction = "";
  for await (const token of tokenizeRtf(toByteSource(bytes), {signal: new AbortController().signal})) {
    if (token.kind === "open") {stack.push(state); state = {...state};}
    else if (token.kind === "close") state = stack.pop()!;
    else if (token.kind === "control") {
      if (token.name === "footer") state.footer = true;
      if (token.name === "plain") state.bold = false;
      if (token.name === "b") state.bold = token.parameter !== 0;
      if (token.name === "fldinst") state.instruction = true;
      if (token.name === "fldrslt") state.result = true;
    } else if (token.kind === "byte" && state.footer) {
      const char = String.fromCharCode(token.byte);
      if (state.instruction) instruction += char;
      else glyphs.push([state.result ? "#" : char, state.bold]);
    }
  }
  return {glyphs, instruction: instruction.trim()};
}

// Recorded WASM glyph weights, including literal/plain controls and paragraph
// resets. Only weight and field evaluation are compared; geometry is independent.
for (const fixture of recorded.cases) for (const format of ["pdf", "docx", "rtf"] as const)
it(`preserves ${fixture.name} weight in ${format}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-page-field-bold/${fixture.name}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), fixture.sha256);
  const output = await convert(input, format);
  if (format === "pdf") {
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, fixture.pages.length);
    for (const [index, expected] of fixture.pages.entries()) {
      const page = pdf.getPage(index), glyphs = page.evaluateDisplayList().glyphs;
      assert.ok(page.extractText().includes(`BODY ${index + 1}`));
      for (const [kind, runs] of Object.entries(expected)) {
        const actual = glyphs.filter(glyph => kind === "header" ? glyph.baselineY === Math.max(...glyphs.map(glyph => glyph.baselineY)) : glyph.baselineY < 100);
        assert.deepEqual(actual.map(glyph => [glyph.unicode, glyph.fontName?.includes("Bold") ?? false]),
          runs.flatMap(([text, bold]) => [...String(text)].map(char => [char, bold])));
      }
    }
    return;
  }
  const entries = format === "docx" ? readZipArchiveEntries(output) : undefined;
  for (const [kind, runs] of Object.entries(fixture.pages[0]!)) {
    if (format === "rtf" && kind === "header") continue;
    const expected = runs.flatMap(([text, bold]) => [...String(text)].map(char => [fixture.field && "123".includes(char) ? "#" : char, bold]));
    if (entries) {
      const nodes = [...elements(parseXml(new TextDecoder().decode(entries.get(`word/${kind}1.xml`))))];
      const fields = nodes.filter(node => node.localName === "fldSimple");
      assert.deepEqual(fields.map(field => attr(field, "instr")?.trim()), fixture.field ? [fixture.field] : []);
      assert.ok(fields.every(field => attr(field, "dirty") === "true"));
      const actual = nodes.filter(node => node.localName === "r").flatMap(run => {
        const weight = run.children.find(node => node.localName === "rPr")?.children.find(node => node.localName === "b");
        const bold = !!weight && attr(weight, "val") !== "0";
        const text = fields.some(field => field.children.includes(run)) ? "#" : [...elements(run)].filter(node => node.localName === "t").map(node => node.text).join("");
        return [...text].map(char => [char, bold]);
      });
      assert.deepEqual(actual, expected);
    } else {
      const {glyphs, instruction} = await rtfFooter(output);
      assert.equal(instruction, fixture.field ?? "");
      assert.deepEqual(glyphs, expected);
    }
  }
});
