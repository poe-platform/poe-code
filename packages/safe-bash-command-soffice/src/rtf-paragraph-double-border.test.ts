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
import cases from "./rtf-paragraph-double-border-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Double border: two 1pt strokes separated by 1pt, zero padding.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const routes = ["sync", "async", "command", "file"] as const;
async function convert(source: string, format: string, route: typeof routes[number]) {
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
for (const sample of cases) it(`retains recorded RTF double border metadata (${sample.format})`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.inputSHA256);
  assert.deepEqual(inspect(await convert(sample.rtf, sample.format, sample.format === "docx" ? "sync" : "async"), sample.format), sample.paragraphs);
});

for (const route of routes) it(`paints the recorded double border bands (${route})`, async () => {
  const sample = cases.find(c => c.format === "odt")!;
  const page = PdfDocument.load(await convert(sample.rtf, "pdf", route)).getPage(0).evaluateDisplayList();
  assert.equal(page.images.length, 0);
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "Border paragraph.Second visible.");
  for (const [index, baseline] of [[0, 721.1], [17, 707.3]] as const) {
    assert.ok(Math.abs(page.glyphs[index]!.matrix[4] - 56.8) < 0.11);
    assert.ok(Math.abs(page.glyphs[index]!.baselineY - baseline) < 0.11);
  }
  assert.equal(page.paths.length, 2);
  for (const [index, path] of page.paths.entries()) {
    assert.equal(path.strokeWidth, 1);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
    assert.ok(!path.dashArray?.length);
    const points = path.segments.filter(s => s.kind === "move" || s.kind === "line").map(s => [s.x, page.height - s.y]);
    const expected = [[56.7, 57.2 + index * 2], [555.25, 57.2 + index * 2]];
    assert.equal(points.length, 2);
    // Writer's inclusive right endpoint differs by one twip from the shared renderer.
    points.forEach((point, i) => point.forEach((value, axis) => assert.ok(Math.abs(value - expected[i]![axis]!) < (axis === 0 ? 0.051 : 0.001))));
  }
});

it("keeps double style per edge, across groups and plain, and clears it with pard or explicit none", async () => {
  const source = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}}\pard\brdrt\brdrdb\brdrw20\brdrl\brdrs\brdrw20 A{\b B}\plain C\par\pard D\par\brdrt\brdrdb\brdrnone E\par\pard\brdrb\brdrdb\brdrs F\par}`;
  const paragraphs = inspect(await convert(source, "docx", "command"), "docx");
  const single = {val: "single", sz: "8", space: "0", color: "000000"};
  assert.deepEqual(paragraphs, [
    {text: "ABC", properties: {top: {...single, val: "double"}, left: single}},
    {text: "D", properties: {}}, {text: "E", properties: {}},
    {text: "F", properties: {bottom: single}}
  ]);
});

it("keeps ODT double-line components on the selected edge only", async () => {
  const source = String.raw`{\rtf1\pard\brdrt\brdrdb\brdrl\brdrs A\par\brdrt\brdrs B\par\brdrt\brdrdb\brdrnone C\par\pard D}`;
  const paragraphs = inspect(await convert(source, "odt", "file"), "odt");
  assert.deepEqual(paragraphs.map(p => p.text), ["A", "B", "C", "D"]);
  assert.deepEqual(paragraphs.map(p => Object.fromEntries(Object.entries(p.properties).filter(([key]) => key.startsWith("border-line-width")))), [
    {"border-line-width-top": "0.0138in 0.0138in 0.0138in"}, {}, {}, {}
  ]);
  assert.equal(paragraphs[0]!.properties["border-top"], "3pt double #000000");
  assert.equal(paragraphs[0]!.properties["border-left"], "0.99pt solid #000000");
  assert.equal(paragraphs[1]!.properties["border-top"], "0.99pt solid #000000");
  assert.equal(paragraphs[2]!.properties["border-top"], "none");
  assert.deepEqual(paragraphs[3]!.properties, {});
});

it("joins double corners and side bands across lines in both PDF renderers", async () => {
  const source = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\pard\fs24\brdrt\brdrdb\brdrb\brdrdb\brdrl\brdrdb\brdrr\brdrdb A\line B\par\pard C}`;
  const pages = await Promise.all((["sync", "command"] as const).map(async route =>
    PdfDocument.load(await convert(source, "pdf", route)).getPage(0).evaluateDisplayList()));
  for (const page of pages) {
    assert.equal(page.glyphs.map(g => g.unicode).join(""), "ABC");
    assert.equal(page.paths.length, 12);
    assert.ok(page.paths.every(path => path.strokeWidth === 1));
  }
  pages[0]!.paths.forEach((path, i) => {
    assert.equal(path.segments.length, pages[1]!.paths[i]!.segments.length);
    path.segments.forEach((point, j) => {
      const other = pages[1]!.paths[i]!.segments[j]!;
      assert.ok((point.kind === "move" || point.kind === "line") && (other.kind === "move" || other.kind === "line"));
      assert.ok(Math.abs(point.x - other.x) < 0.11 && Math.abs(point.y - other.y) < 0.11);
    });
  });
});

it("restores double borders after spilled nested groups and isolates retained snapshots", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const input = encode(String.raw`{\rtf1\pard\brdrt\brdrdb ${"{".repeat(260)}\brdrs Single\par${"}".repeat(260)}Double\par\pard Reset}`);
    const position = await storage.append(input), text = new RetainedRtfText(storage, signal);
    const snapshot = await text.retain(position, input.length, true);
    assert.equal(snapshot.count, 3);
    const single = (await text.paragraphBox(snapshot, 0))!.borders.top!;
    const double = (await text.paragraphBox(snapshot, 1))!.borders.top!;
    assert.notEqual(single.style, "double");
    assert.deepEqual(double, {width: 3, color: "000000", style: "double"});
    assert.equal(await text.paragraphBox(snapshot, 2), undefined);
    const plain = encode(String.raw`{\rtf1 Plain}`), next = await text.retain(await storage.append(plain), plain.length, true);
    assert.equal(await text.paragraphBox(next, 0), undefined);
    assert.deepEqual((await text.paragraphBox(snapshot, 1))!.borders.top, double);
    assert.deepEqual(new Uint8Array(await storage.read(position, input.length)), input);
  } finally {await storage.close(); await fs.destroy();}
});

for (const failure of ["cancel", "output"] as const) it(`preserves double-border input and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), source = encode(cases[0]!.rtf), previous = encode("existing output");
  const controller = new AbortController();
  try {
    await writeFuseFile(fs, "/source.rtf", source);
    await writeFuseFile(fs, "/source.docx", previous);
    if (failure === "cancel") controller.abort(new Error("cancel conversion"));
    await assert.rejects(async () => createSofficeCommand(failure === "output" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/source.rtf"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "cancel" ? {message: "cancel conversion"} : {message: "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/source.rtf"), source);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["source.docx", "source.rtf"]);
  } finally {await fs.destroy();}
});
