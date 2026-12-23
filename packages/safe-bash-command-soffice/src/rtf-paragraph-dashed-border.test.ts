import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {RetainedRtfText} from "./retained-rtf.js";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./rtf-paragraph-dashed-border-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Dashed border: 8pt strokes separated by 2.5pt, zero padding.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
async function convert(source: string, format: string, route: "sync" | "async" | "command" | "file") {
  const input = encode(source), original = input.slice(), args = ["--headless", "--convert-to", format, "/source.rtf"];
  if (route === "sync" || route === "async") {
    const files = new Map([["/source.rtf", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/source.rtf"), original);
    return files.get(`/source.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.rtf", input);
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/source.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), [`source.${format}`, "source.rtf"].sort());
    return await readFuseFile(fs, `/source.${format}`);
  } finally {await fs.destroy();}
}
function inspect(output: Uint8Array, format: string) {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true}))];
  const styles = new Map(nodes.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const text = (n: XmlElement): string => n.name === "text:s" ? " ".repeat(Number(attr(n, "text:c") ?? 1)) : n.content.map(c => c.kind === "element" ? text(c) : c.kind === "text" ? c.text : "").join("");
  return nodes.filter(n => n.name === (format === "docx" ? "w:p" : "text:p")).map(n => {
    const props = format === "docx" ? n.children.find(c => c.name === "w:pPr")?.children.find(c => c.name === "w:pBdr") : styles.get(attr(n, "text:style-name"))?.children.find(c => c.name === "style:paragraph-properties");
    const properties = format === "docx" ? Object.fromEntries((props?.children ?? []).map(edge => [edge.name.slice(2), Object.fromEntries(edge.attributes.map(a => [a.name.slice(2), a.value]))]))
      : Object.fromEntries((props?.attributes ?? []).filter(a => a.name.startsWith("fo:border") || a.name.startsWith("fo:padding") || a.name.startsWith("style:border-line-width")).map(a => [a.name.slice(a.name.indexOf(":") + 1), a.value]));
    return {text: format === "docx" ? [...elements(n)].filter(c => c.name === "w:t").map(text).join("") : text(n), properties};
  });
}
for (const sample of cases) it(`retains recorded RTF dashed border metadata (${sample.format})`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.inputSHA256);
  assert.deepEqual(inspect(await convert(sample.rtf, sample.format, sample.format === "docx" ? "sync" : "async"), sample.format), sample.paragraphs);
});

for (const sample of cases) for (const route of ["sync", "command"] as const)
it(`paints recorded dashed border geometry (${sample.format} ${route})`, async () => {
  const page = PdfDocument.load(await convert(sample.rtf, "pdf", route)).getPage(0).evaluateDisplayList();
  assert.equal(page.images.length, 0);
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "Border paragraph.Second visible.");
  assert.equal(page.paths.length, sample.pdf.paths.length);
  for (const [index, expected] of sample.pdf.paths.entries()) {
    const path = page.paths[index]!;
    assert.equal(path.strokeWidth, expected.width);
    assert.deepEqual(path.strokeColor, expected.color);
    assert.deepEqual(path.dashArray, expected.dash);
    assert.equal(path.dashPhase, expected.phase);
    assert.equal(path.segments.length, expected.segments.length);
    path.segments.forEach((segment, i) => {
      assert.ok(segment.kind === "move" || segment.kind === "line");
      assert.ok(Math.abs(segment.x - expected.segments[i]!.x) < 0.11);
      assert.ok(Math.abs(segment.y - expected.segments[i]!.y) < 0.11);
    });
  }
  sample.pdf.glyphs.forEach((expected, i) => {
    const actual = page.glyphs[i ? 17 : 0]!;
    assert.ok(Math.abs(actual.matrix[4] - Number(expected[1])) < 0.11);
    assert.ok(Math.abs(actual.baselineY - Number(expected[2])) < 0.11);
  });
  const solid = PdfDocument.load(await convert(sample.rtf.replace("brdrdash", "brdrs"), "pdf", route)).getPage(0).evaluateDisplayList();
  assert.deepEqual(page.glyphs, solid.glyphs);
  assert.deepEqual(page.paths.map(({dashArray: _dash, dashPhase: _phase, ...path}) => path),
    solid.paths.map(({dashArray: _dash, dashPhase: _phase, ...path}) => path));
});

for (const route of ["command", "file"] as const) it(`retains dashed DOCX metadata through ${route}`, async () => {
  assert.deepEqual(inspect(await convert(cases[0]!.rtf, "docx", route), "docx"), cases[0]!.paragraphs);
});

it("paints dashed borders after an editable ODT round trip", async () => {
  const sample = cases.find(c => c.format === "odt")!;
  const output = await convert(sample.rtf, sample.format, "async");
  const files = new Map([[`/source.${sample.format}`, output]]);
  const result = await runSofficeCli(["--convert-to", "pdf", `/source.${sample.format}`], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const page = PdfDocument.load(files.get("/source.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "Border paragraph.Second visible.");
  assert.ok(page.paths.length);
  for (const path of page.paths) assert.deepEqual(path.dashArray, sample.pdf.paths[0]!.dash);
});

it("keeps dashed style per edge, across groups and plain, and clears it with pard or explicit none", async () => {
  const source = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}}\pard\brdrt\brdrdash\brdrw20\brdrl\brdrs\brdrw20 A{\b B}\plain C\par\pard D\par\brdrt\brdrdash\brdrnone E\par\pard\brdrb\brdrdash\brdrs F\par}`;
  const paragraphs = inspect(await convert(source, "docx", "command"), "docx");
  const single = {val: "single", sz: "8", space: "0", color: "000000"};
  assert.deepEqual(paragraphs, [
    {text: "ABC", properties: {top: {...single, val: "dashed"}, left: single}},
    {text: "D", properties: {}}, {text: "E", properties: {}},
    {text: "F", properties: {bottom: single}}
  ]);
});

it("ignores unselected and hidden dashed controls and preserves character formatting", async () => {
  const source = String.raw`{\rtf1\pard\brdrdash Plain\par\pard\brdrt\brdrdash{\*\unknown\brdrs Hidden}\b Bold\b0\par\pard\brdrt\brdrdash\brdrnil None}`;
  const output = await convert(source, "docx", "sync");
  assert.deepEqual(inspect(output, "docx"), [
    {text: "Plain", properties: {}},
    {text: "Bold", properties: {top: {val: "dashed", sz: "8", space: "0", color: "000000"}}},
    {text: "None", properties: {}}
  ]);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))];
  assert.ok(nodes.some(n => n.name === "w:b"));
  assert.ok(nodes.every(n => n.name !== "w:tbl" && n.name !== "w:drawing"));
});

it("replaces dashed style independently of solid, dotted and double", async () => {
  const controls = [["brdrs", "single"], ["brdrdot", "dotted"], ["brdrdb", "double"]] as const;
  const source = `{\\rtf1${controls.map(([control]) => `\\pard\\brdrt\\${control}\\brdrdash Dashed\\par\\pard\\brdrt\\brdrdash\\${control} Other\\par`).join("")}}`;
  const paragraphs = inspect(await convert(source, "docx", "command"), "docx");
  assert.deepEqual(paragraphs.map(p => p.properties), controls.flatMap(([, style]) => ["dashed", style].map(val => ({top: {val, sz: "8", space: "0", color: "000000"}}))));
});

it("keeps ODT dashed style on the selected edge only", async () => {
  const source = String.raw`{\rtf1\pard\brdrt\brdrdash\brdrl\brdrs A\par\brdrt\brdrs B\par\brdrt\brdrdash\brdrnone C\par\pard D}`;
  const paragraphs = inspect(await convert(source, "odt", "file"), "odt");
  assert.deepEqual(paragraphs.map(p => p.text), ["A", "B", "C", "D"]);
  assert.ok(paragraphs.every(p => !Object.keys(p.properties).some(key => key.startsWith("border-line-width"))));
  assert.equal(paragraphs[0]!.properties["border-top"], "0.99pt dashed #000000");
  assert.equal(paragraphs[0]!.properties["border-left"], "0.99pt solid #000000");
  assert.equal(paragraphs[1]!.properties["border-top"], "0.99pt solid #000000");
  assert.equal(paragraphs[2]!.properties["border-top"], "none");
  assert.deepEqual(paragraphs[3]!.properties, {});
});

it("restores dashed borders after spilled nested groups and isolates retained snapshots", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const input = encode(String.raw`{\rtf1\pard\brdrt\brdrdash ${"{".repeat(260)}\brdrs Single\par${"}".repeat(260)}Dashed\par\pard Reset}`);
    const position = await storage.append(input), text = new RetainedRtfText(storage, signal);
    const snapshot = await text.retain(position, input.length, true);
    assert.equal(snapshot.count, 3);
    const single = (await text.paragraphBox(snapshot, 0))!.borders.top!;
    const dashed = (await text.paragraphBox(snapshot, 1))!.borders.top!;
    assert.notEqual(single.style, "dashed");
    assert.deepEqual(dashed, {width: 1, color: "000000", style: "dashed"});
    assert.equal(await text.paragraphBox(snapshot, 2), undefined);
    const plain = encode(String.raw`{\rtf1 Plain}`), next = await text.retain(await storage.append(plain), plain.length, true);
    assert.equal(await text.paragraphBox(next, 0), undefined);
    assert.deepEqual((await text.paragraphBox(snapshot, 1))!.borders.top, dashed);
    assert.deepEqual(new Uint8Array(await storage.read(position, input.length)), input);
  } finally {await storage.close(); await fs.destroy();}
});

for (const failure of ["cancel", "output"] as const) it(`preserves dashed-border input and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), source = encode(cases[0]!.rtf), previous = encode("existing output");
  const controller = new AbortController();
  try {
    await writeFuseFile(fs, "/source.rtf", source);
    await writeFuseFile(fs, "/source.docx", previous);
    if (failure === "cancel") controller.abort(new Error("cancel conversion"));
    await assert.rejects(async () => await createSofficeCommand(failure === "output" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/source.rtf"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "cancel" ? {message: "cancel conversion"} : {message: "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/source.rtf"), source);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["source.docx", "source.rtf"]);
  } finally {await fs.destroy();}
});
