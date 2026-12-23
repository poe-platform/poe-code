import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-column-separators.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync", format: string, extension = "rtf") {
  const fs = createMemoryFuseFileSystem(), source = `/input.${extension}`, destination = `/input.${format}`;
  const original = input.slice(), previous = encode("previous output"), files = new Map([[source, input], [destination, previous]]);
  const args = ["--headless", "--convert-to", format, "--outdir", "/", source];
  let stderr = "";
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, source, input); await writeFuseFile(fs, destination, previous);
    const buffered = route === "sync" || route === "async";
    const result = buffered ? await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(buffered ? files.get(source) : await readFuseFile(fs, source), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [source.slice(1), destination.slice(1)].sort());
    return buffered ? files.get(destination)! : await readFuseFile(fs, destination);
  } finally {await fs.destroy();}
}
function columns(bytes: Uint8Array, format: string) {
  const part = format === "docx" ? "word/document.xml" : "content.xml";
  return [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get(part))))]
    .filter(node => node.name === (format === "docx" ? "w:cols" : "style:columns"));
}
const enabled = (node: XmlElement) => node.name === "w:cols" ? ["1", "true", "on"].includes(attr(node, "w:sep") ?? "")
  : node.children.some(child => child.name === "style:column-sep");
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.12, `${actual} vs ${expected}`);

// Recorded WASM geometry; property removal must leave every glyph unchanged.
for (const route of ["command", "sync"] as const) for (const sample of recorded.cases)
it(`paints the recorded RTF column separator (${sample.name}, ${route})`, async () => {
  const input = encode(sample.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const pdf = PdfDocument.load(await convert(input, route, "pdf"));
  const baseline = PdfDocument.load(await convert(encode(sample.rtf.replace("\\linebetcol", "")), route, "pdf"));
  assert.equal(pdf.pageCount, 1); assert.equal(baseline.pageCount, 1);
  const page = pdf.getPage(0), display = page.evaluateDisplayList(), plain = baseline.getPage(0).evaluateDisplayList();
  assert.deepEqual(display.glyphs, plain.glyphs); assert.equal(plain.paths.length, 0);
  const text = display.glyphs.map(glyph => glyph.unicode).join("");
  assert.equal(text, sample.text.split("\n").join(""));
  for (const start of sample.starts) {
    const glyph = display.glyphs[text.indexOf(start.text)]; assert.ok(glyph);
    near(glyph.matrix[4], start.origin[0]!); near(page.height - glyph.baselineY, start.origin[1]!);
  }
  assert.equal(display.paths.length, 1);
  const separator = display.paths[0]!, rect = separator.segments[0];
  assert.deepEqual(separator.fillColor, {r: 0, g: 0, b: 0}); assert.equal(separator.strokeWidth, 0.1);
  assert.ok(rect?.kind === "rect");
  [rect.x, rect.y, rect.width, rect.height].forEach((value, index) => near(value, sample.separator[index]!));
});
for (const route of ["command", "async"] as const) for (const sample of recorded.cases) for (const format of ["docx", "odt"])
it(`retains editable separators and column geometry (${sample.name}, ${route}, ${format})`, async () => {
  const output = columns(await convert(encode(sample.rtf), route, format), format);
  const baseline = columns(await convert(encode(sample.rtf.replace("\\linebetcol", "")), route, format), format);
  assert.equal(output.length, 1); assert.ok(enabled(output[0]!));
  assert.deepEqual(output.map(node => ({...node,
    attributes: node.attributes.filter(attribute => attribute.name !== "w:sep"),
    children: node.children.filter(child => child.name !== "style:column-sep"),
    content: node.content.filter(child => child.kind !== "element" || child.name !== "style:column-sep")
  })), baseline);
});
for (const route of ["command", "async"] as const) for (const format of ["docx", "odt"])
it(`keeps the separator across text resets and clears it at sectd (${route}, ${format})`, async () => {
  const source = String.raw`{\rtf1\sectd\cols2\linebetcol\plain\pard First\par\sect Second\par\sect\sectd\cols2 Third\par}`;
  assert.deepEqual(columns(await convert(encode(source), route, format), format).map(enabled), [true, true, false]);
  const ignored = String.raw`{\rtf1\cols2{\*\unknown\linebetcol} Body\par}`;
  assert.deepEqual(columns(await convert(encode(ignored), route, format), format).map(enabled), [false]);
});
for (const route of ["command", "sync"] as const)
it(`keeps separators independent of count, gap and explicit widths (${route})`, async () => {
  for (const [controls, boundaries] of [
    [String.raw`\cols1`, []],
    [String.raw`\cols2\colsx1440`, [306]],
    [String.raw`\cols2\colno1\colw2880\colsr720\colno2\colw5760`, [234]],
    [String.raw`\cols3\colno1\colsr1440\colno2\colsr360`, [234, 405]]
  ] as const) {
    const source = String.raw`{\rtf1\margl1440\margr1440\margt1440\margb1440\linebetcol` + controls + String.raw`\plain\pard Short\par}`;
    const page = PdfDocument.load(await convert(encode(source), route, "pdf")).getPage(0).evaluateDisplayList();
    const plain = PdfDocument.load(await convert(encode(source.replace("\\linebetcol", "")), route, "pdf")).getPage(0).evaluateDisplayList();
    assert.deepEqual(page.glyphs, plain.glyphs); assert.equal(plain.paths.length, 0);
    assert.equal(page.paths.length, boundaries.length);
    for (const [index, path] of page.paths.entries()) {
      const rect = path.segments[0]; assert.ok(rect?.kind === "rect");
      near(rect.x, boundaries[index]!); near(rect.y + rect.height, 720);
      assert.ok(rect.height > 10 && rect.height < 20, "short text does not produce a full-page separator");
    }
  }
});
for (const route of ["command", "sync"] as const)
it(`resets the painted separator at the next section (${route})`, async () => {
  const source = String.raw`{\rtf1\sectd\cols2\linebetcol First\par\sect Second\par\sect\sectd\cols2 Third\par}`;
  const pdf = PdfDocument.load(await convert(encode(source), route, "pdf"));
  assert.equal(pdf.pageCount, 3);
  assert.deepEqual(Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList().paths.length), [1, 1, 0]);
});
for (const format of ["docx", "odt"])
it(`reopens the separator from exported ${format}`, async () => {
  const sample = recorded.cases[0]!;
  const editable = await convert(encode(sample.rtf), "command", format);
  const pdf = PdfDocument.load(await convert(editable, "command", "pdf", format));
  assert.equal(pdf.pageCount, 1);
  const paths = pdf.getPage(0).evaluateDisplayList().paths;
  assert.equal(paths.length, 1);
  const rect = paths[0]!.segments[0]; assert.ok(rect?.kind === "rect");
  [rect.x, rect.y, rect.width, rect.height].forEach((value, index) => near(value, sample.separator[index]!));
  const other = format === "docx" ? "odt" : "docx";
  assert.ok(columns(await convert(editable, "command", other, format), other).some(enabled));
});
for (const route of ["file", "async"] as const)
it(`exposes separator rendering through the ${route} wrapper`, async () => {
  const pdf = PdfDocument.load(await convert(encode(recorded.cases[0]!.rtf), route, "pdf"));
  assert.equal(pdf.getPage(0).evaluateDisplayList().paths.length, 1);
});
