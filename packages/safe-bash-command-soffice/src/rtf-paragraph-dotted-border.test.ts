import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {RetainedRtfText} from "./retained-rtf.js";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./rtf-paragraph-dotted-border-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Dotted variants of the same 1pt black top border, zero gap.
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
      : Object.fromEntries((props?.attributes ?? []).filter(a => a.name.startsWith("fo:border") || a.name.startsWith("fo:padding")).map(a => [a.name.slice(3), a.value]));
    return {text: format === "docx" ? [...elements(n)].filter(c => c.name === "w:t").map(text).join("") : text(n), properties};
  });
}
for (const sample of cases) it(`retains recorded dotted border metadata: ${sample.name}`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.inputSHA256);
  assert.deepEqual(inspect(await convert(sample.rtf, sample.format, sample.format === "docx" ? "sync" : "async"), sample.format), sample.paragraphs);
});
for (const route of ["command", "file"] as const) it(`retains dotted border through ${route}`, async () => {
  const sample = cases[0]!;
  assert.deepEqual(inspect(await convert(sample.rtf, "docx", route), "docx"), sample.paragraphs);
});
for (const sample of cases) for (const route of ["sync", "command"] as const) it(`paints recorded dotted border: ${sample.name} (${route})`, async () => {
  const page = PdfDocument.load(await convert(sample.rtf, "pdf", route)).getPage(0).evaluateDisplayList();
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "Border paragraph.Second visible.");
  assert.equal(page.paths.length, sample.pdf.paths.length);
  for (const [i, expected] of sample.pdf.paths.entries()) {
    const path = page.paths[i]!;
    assert.deepEqual(path.dashArray, expected.dash);
    assert.equal(path.dashPhase, 0);
    assert.equal(path.strokeWidth, expected.width);
    assert.deepEqual(path.strokeColor, expected.color);
    assert.equal(path.segments.length, expected.segments.length);
    for (const [j, point] of expected.segments.entries()) {
      const actual = path.segments[j]!;
      assert.ok(actual.kind === "move" || actual.kind === "line");
      assert.equal(actual.kind, point.kind);
      assert.ok(Math.abs(actual.x - point.x) < 0.11);
      assert.ok(Math.abs(actual.y - point.y) < 0.11);
    }
  }
  for (const [i, position] of sample.pdf.glyphs.entries()) {
    const glyph = page.glyphs[i ? 17 : 0]!;
    assert.ok(Math.abs(glyph.matrix[4] - position[0]!) < 0.11);
    assert.ok(Math.abs(glyph.baselineY - position[1]!) < 0.11);
  }
  const solid = PdfDocument.load(await convert(sample.rtf.replace("\\brdrdot", "\\brdrs"), "pdf", route)).getPage(0).evaluateDisplayList();
  assert.deepEqual(page.glyphs, solid.glyphs);
  for (const [i, path] of page.paths.entries()) {
    const {dashArray: ignoredDash, dashPhase: ignoredPhase, ...geometry} = path;
    assert.deepEqual(geometry, solid.paths[i]);
  }
});
const controlSource = (body: string) => cases[0]!.rtf.slice(0, cases[0]!.rtf.indexOf("\\pard")) + body + "}";
const edge = (val: string) => ({val, sz: "8", space: "0", color: "000000"});
for (const [name, body, paragraphs] of [
  ["plain keeps dotted; pard resets", String.raw`\pard\brdrt\brdrdot\brdrw20\plain Dotted\par\pard Reset\par`, [
    {text: "Dotted", properties: {top: edge("dotted")}}, {text: "Reset", properties: {}}]],
  ["explicit none", String.raw`\pard\brdrt\brdrdot\brdrnone None\par`, [{text: "None", properties: {}}]],
  ["unselected style", String.raw`\pard\brdrdot None\par`, [{text: "None", properties: {}}]],
  ["independent sides", String.raw`\pard\brdrt\brdrdot\brdrw20\brdrb\brdrs\brdrw20 Both\par`, [{text: "Both", properties: {top: edge("dotted"), bottom: edge("single")}}]],
  ["solid overwrites dotted", String.raw`\pard\brdrt\brdrdot\brdrs Solid\par`, [{text: "Solid", properties: {top: edge("single")}}]],
  ["dotted overwrites double", String.raw`\pard\brdrt\brdrdb\brdrdot Dotted\par`, [{text: "Dotted", properties: {top: edge("dotted")}}]],
  ["double overwrites dotted", String.raw`\pard\brdrt\brdrdot\brdrdb Double\par`, [{text: "Double", properties: {top: edge("double")}}]],
  ["removal clears dotted style", String.raw`\pard\brdrt\brdrdot\brdrnone\brdrs Solid\par`, [{text: "Solid", properties: {top: edge("single")}}]],
  ["nested group restores style", String.raw`\pard\brdrt\brdrdot{\brdrs Solid\par}Dotted\par`, [
    {text: "Solid", properties: {top: edge("single")}}, {text: "Dotted", properties: {top: edge("dotted")}}]],
  ["hidden destination cannot change style", String.raw`\pard\brdrt\brdrdot{\*\unknown\brdrs HIDDEN}Dotted\par`, [{text: "Dotted", properties: {top: edge("dotted")}}]],
] as const) it(`scopes dotted borders: ${name}`, async () => {
  assert.deepEqual(inspect(await convert(controlSource(body), "docx", "sync"), "docx"), paragraphs);
});
it("restores dotted style from spilled groups and keeps retained snapshots independent", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const input = encode(controlSource(String.raw`\pard\brdrt\brdrdot ${"{".repeat(260)}\brdrs Solid\par${"}".repeat(260)}Dotted\par\pard Reset`));
    const text = new RetainedRtfText(storage, signal), position = await storage.append(input);
    const snapshot = await text.retain(position, input.length, true);
    assert.equal(snapshot.count, 3);
    assert.equal((await text.paragraphBox(snapshot, 0))!.borders.top!.style, "single");
    assert.deepEqual((await text.paragraphBox(snapshot, 1))!.borders.top, {width: 1, color: "000000", style: "dotted"});
    assert.equal(await text.paragraphBox(snapshot, 2), undefined);
    const plain = encode(String.raw`{\rtf1 Plain}`), next = await text.retain(await storage.append(plain), plain.length, true);
    assert.equal(await text.paragraphBox(next, 0), undefined);
    assert.equal((await text.paragraphBox(snapshot, 1))!.borders.top!.style, "dotted");
    assert.deepEqual(new Uint8Array(await storage.read(position, input.length)), input);
  } finally {await storage.close(); await fs.destroy();}
});
it("preserves previous output and cleans up when dotted conversion exceeds the output budget", async () => {
  const fs = createMemoryFuseFileSystem(), source = encode(cases[0]!.rtf), previous = encode("previous DOCX");
  try {
    await writeFuseFile(fs, "/source.rtf", source);
    await writeFuseFile(fs, "/source.docx", previous);
    await assert.rejects(async () => await createSofficeCommand({limits: {maxOutputBytes: 1}}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "docx", "/source.rtf"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}), {message: "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/source.rtf"), source);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["source.docx", "source.rtf"]);
  } finally {await fs.destroy();}
});
