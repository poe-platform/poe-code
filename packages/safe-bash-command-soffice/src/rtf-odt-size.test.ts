import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument, type PdfDisplayList} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import inputs from "./rtf-docx-family-cases.json" with {type: "json"};
import controls from "./rtf-odt-family-controls.json" with {type: "json"};
import recorded from "./rtf-odt-size-cases.json" with {type: "json"};
import paintControls from "./fixtures/rtf-body-origin/odt-size-paint.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM ODT exports,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0; no live reference tool.
const encode = (value: string) => new TextEncoder().encode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function sizes(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), root = parseXml(new TextDecoder().decode(parts.get("content.xml")), {retainContent: true});
  const styles = new Map([...elements(root)].filter(node => node.name === "style:style").map(node => [attr(node, "style:name"), node]));
  const read = (node: XmlElement, size?: string): (string | undefined)[][] => {
    const properties = styles.get(attr(node, "text:style-name"))?.children.find(node => node.name === "style:text-properties");
    size = properties && attr(properties, "fo:font-size") || size;
    if (node.name === "text:s") return Array.from({length: Number(attr(node, "text:c") ?? 1)}, () => [" ", size]);
    if (node.name === "text:tab") return [["\t", size]];
    if (node.name === "text:line-break") return [["\n", size]];
    return node.content.flatMap(child => child.kind === "element" ? read(child, size) : child.kind === "text" ? [...child.text].map(character => [character, size]) : []);
  };
  return [...elements(root)].filter(node => node.name === "text:p").map(node => read(node));
}

for (const sample of recorded)
it(`preserves recorded RTF ODT sizes and paragraph resets: ${sample.name}`, async () => {
  const source = inputs.find(input => input.name === sample.name)!, input = encode(source.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), source.inputSHA256);
  const files = new Map([["/input.rtf", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(sizes(files.get("/input.odt")!), sample.paragraphs.map(runs => runs.flatMap(run => [...run.text].map(character => [character, run.size]))));
  assert.deepEqual(files.get("/input.rtf"), input);
});

for (const [name, body, expected] of [
  ["odd half-points, emphasis and nested family groups", String.raw`\fs23 A{\b\f1\fs37 B{\i\fs19 C}\fs25 D}\fs23 E\par\plain\f0\fs22 F`, [[['A', '11.5pt'], ['B', '18.5pt'], ['C', '9.5pt'], ['D', '12.5pt'], ['E', '11.5pt']], [['F', '11pt']]]],
  ["plain and group resets", String.raw`\fs31 A{\fs37 B\plain C}D\par\plain E`, [[['A', '15.5pt'], ['B', '18.5pt'], ['C', '12pt'], ['D', '15.5pt']], [['E', '12pt']]]],
  ["Unicode and XML escapes", String.raw`\fs19 <&\u233?{\fs37 \u945?}\fs23 \u-10179?\u-8704?`, [[['<', '9.5pt'], ['&', '9.5pt'], ['é', '9.5pt'], ['α', '18.5pt'], ['😀', '11.5pt']]]],
  ["empty groups and paragraphs", String.raw`\fs23 A{\fs37 }\par\par\fs19 B\par`, [[['A', '11.5pt']], [], [['B', '9.5pt']]]],
  ["no explicit size", "DEFAULT", [[..."DEFAULT"].map(character => [character, '12pt'])]],
  ["empty document", "", [[]]]
] as const)
it(`retains scoped ODT sizes for ${name}`, async () => {
  const input = encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}{\f1 Arial;}}${body}}`);
  const files = new Map([["/input.rtf", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(sizes(files.get("/input.odt")!), expected);
  assert.deepEqual(files.get("/input.rtf"), input);
});

for (const route of ["file", "command"] as const)
it(`exposes scoped RTF ODT sizes through ${route}`, async () => {
  const sample = recorded.find(sample => sample.name === "size-mixed")!;
  const input = encode(inputs.find(input => input.name === sample.name)!.rtf), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "odt", "/input.rtf"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(sizes(await readFuseFile(fs, "/input.odt")), sample.paragraphs.map(runs => runs.flatMap(run => [...run.text].map(character => [character, run.size]))));
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const sample of controls.controls)
it(`preserves normalized size ownership for ${sample.name}`, async () => {
  const input = encode(sample.rtf.replaceAll("\\f0", "\\f0\\fs23").replaceAll("\\f1", "\\f1\\fs37").replaceAll("\\f2", "\\f2\\fs19").replaceAll("\\f3", "\\f3\\fs25").replaceAll("\\f4", "\\f4\\fs31"));
  const points = new Map([["Calibri", "11.5pt"], ["Arial", "18.5pt"], ["Courier New", "9.5pt"], ["Liberation Mono", "12.5pt"], ['ACME & "Sans" <One>', "15.5pt"]]);
  const files = new Map([["/input.rtf", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(sizes(files.get("/input.odt")!), sample.paragraphs.map(runs => runs.flatMap(([text, family]) => [...text!].map(character => [character, family ? points.get(family) : "12pt"]))));
  assert.deepEqual(files.get("/input.rtf"), input);
});

// Pristine paint, removing only the measured RTF body X translation.
// Advance endpoints avoid subtraction noise in evaluated PDF glyph widths.
// Maximum observed inverse-X noise is 2.85e-14pt; all other paint stays exact.
function paintHash(display: PdfDisplayList, offset: number) {
  const x = (value: number) => Math.round((value + 1e-10) * 1e9) / 1e9;
  const {operations: ignoredOperations, ...paint} = display;
  return createHash("sha256").update(JSON.stringify({...paint, glyphs: display.glyphs.map(glyph => {
    const {advanceWidth, ...paint} = glyph;
    return {...paint, advanceEnd: x(glyph.matrix[4] + advanceWidth - offset),
      matrix: glyph.matrix.map((value, index) => index === 4 ? x(value - offset) : value),
      bbox: glyph.bbox.map((value, index) => index === 0 || index === 2 ? x(value - offset) : value),
      ...(glyph.outline ? {outline: {...glyph.outline, segments: glyph.outline.segments.map(segment =>
        Object.fromEntries(Object.entries(segment).map(([key, value]) =>
          [key, (key === "x" || key === "x1" || key === "x2") && typeof value === "number" ? x(value - offset) : value])))}} : {})};
  })})).digest("hex");
}

for (const sample of recorded)
it(`preserves direct DOCX/HTML bytes and PDF paint apart from the body origin for ${sample.name}`, async () => {
  const input = encode(inputs.find(input => input.name === sample.name)!.rtf);
  for (const [format, digest] of Object.entries(sample.unchanged)) {
    const files = new Map([["/input.rtf", input]]);
    const result = await runSofficeCli(["--convert-to", format, "/input.rtf"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = files.get(`/input.${format}`)!;
    if (format === "pdf") {
      const pdf = PdfDocument.load(output);
      assert.deepEqual(Array.from({length: pdf.pageCount}, (_, page) => paintHash(pdf.getPage(page).evaluateDisplayList(), 0.1)), paintControls[sample.name as keyof typeof paintControls]);
    } else assert.equal(createHash("sha256").update(output).digest("hex"), digest, format);
    assert.deepEqual(files.get("/input.rtf"), input);
  }
});
