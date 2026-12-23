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
import cases from "./rtf-border-color-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Color-only variants of the same 1pt solid top border, zero gap.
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
for (const sample of cases) it(`retains recorded RTF border color ${sample.name}`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.inputSHA256);
  const route = sample.format === "docx" ? "sync" : "async";
  assert.deepEqual(inspect(await convert(sample.rtf, sample.format, route), sample.format), sample.paragraphs);
});

for (const route of ["command", "file"] as const) it(`retains RTF border color through ${route}`, async () => {
  const sample = cases.find(c => c.name === "docx-colored")!;
  assert.deepEqual(inspect(await convert(sample.rtf, "docx", route), "docx"), sample.paragraphs);
});

it("paints only the paragraph border blue without changing its geometry or text", async () => {
  const colored = cases.find(c => c.name === "odt-colored")!, black = cases.find(c => c.name === "odt-top")!;
  const bluePage = PdfDocument.load(await convert(colored.rtf, "pdf", "command")).getPage(0).evaluateDisplayList();
  const blackPage = PdfDocument.load(await convert(black.rtf, "pdf", "command")).getPage(0).evaluateDisplayList();
  assert.ok(bluePage.paths.length);
  assert.equal(bluePage.paths.length, blackPage.paths.length);
  for (const [index, path] of bluePage.paths.entries()) {
    const baseline = blackPage.paths[index]!;
    const colorKey = path.fillColor ? "fillColor" : "strokeColor";
    for (const [component, expected] of Object.entries({r: 30 / 255, g: 80 / 255, b: 180 / 255}))
      assert.ok(Math.abs(path[colorKey]![component as "r" | "g" | "b"] - expected) < 0.000001);
    assert.deepEqual({...path, [colorKey]: baseline[colorKey]}, baseline);
  }
  assert.deepEqual(bluePage.glyphs, blackPage.glyphs);
  assert.equal(bluePage.glyphs.map(g => g.unicode).join(""), "Border paragraph.Second visible.");
});

const colored = cases.find(c => c.name === "docx-colored")!;
const controlSource = (body: string) => colored.rtf.slice(0, colored.rtf.indexOf("\\pard")) + body + "}";
const edge = (color: string) => ({val: "single", sz: "8", space: "0", color});
for (const [name, body, paragraphs] of [
  ["plain retains color; pard clears it", String.raw`\pard\brdrt\brdrs\brdrw20\brdrcf1\plain Blue\par\pard Reset\par`, [
    {text: "Blue", properties: {top: edge("1E50B4")}}, {text: "Reset", properties: {}}]],
  ["explicit none", String.raw`\pard\brdrt\brdrs\brdrcf1\brdrnone None\par`, [{text: "None", properties: {}}]],
  ["unselected color", String.raw`\pard\brdrcf1 None\par`, [{text: "None", properties: {}}]],
  ["automatic color resets selected edge", String.raw`\pard\brdrt\brdrs\brdrw20\brdrcf1\brdrcf0 Black\par`, [{text: "Black", properties: {top: edge("000000")}}]],
  ["independent side colors", String.raw`\pard\brdrt\brdrs\brdrw20\brdrcf1\brdrb\brdrs\brdrw20\brdrcf0 Two\par`, [{text: "Two", properties: {top: edge("1E50B4"), bottom: edge("000000")}}]],
  ["nested group restores selected color", String.raw`\pard\brdrt\brdrs\brdrw20\brdrcf1{\brdrcf0 Black\par}Blue\par`, [
    {text: "Black", properties: {top: edge("000000")}}, {text: "Blue", properties: {top: edge("1E50B4")}}]],
  ["hidden destinations cannot recolor", String.raw`\pard\brdrt\brdrs\brdrw20\brdrcf1{\*\unknown\brdrcf0 HIDDEN}Blue\par`, [{text: "Blue", properties: {top: edge("1E50B4")}}]],
] as const) it(`keeps paragraph border colors scoped: ${name}`, async () => {
  assert.deepEqual(inspect(await convert(controlSource(body), "docx", "sync"), "docx"), paragraphs);
});

it("rejects an invalid selected border color without replacing output or leaking files", async () => {
  const fs = createMemoryFuseFileSystem();
  const source = encode(controlSource(String.raw`\pard\brdrt\brdrs\brdrcf2 Invalid\par`)), previous = encode("previous DOCX");
  try {
    await writeFuseFile(fs, "/source.rtf", source);
    await writeFuseFile(fs, "/source.docx", previous);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "docx", "/source.rtf"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}});
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes("Invalid RTF color reference"), stderr);
    assert.deepEqual(await readFuseFile(fs, "/source.rtf"), source);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["source.docx", "source.rtf"]);
  } finally {await fs.destroy();}
});

it("restores border colors after group eviction and isolates retained snapshots", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const bytes = encode(controlSource(String.raw`\pard\brdrt\brdrs\brdrw20\brdrcf1 ${"{".repeat(260)}\brdrcf0 Black\par${"}".repeat(260)}Blue\par`));
    const position = await storage.append(bytes), text = new RetainedRtfText(storage, signal);
    const snapshot = await text.retain(position, bytes.length, true);
    assert.equal(snapshot.count, 2);
    assert.deepEqual(await Promise.all([0, 1].map(async i => (await text.paragraphBox(snapshot, i))?.borders.top?.color.toLowerCase())), ["000000", "1e50b4"]);
    const black = encode(controlSource(String.raw`\pard\brdrt\brdrs\brdrw20 Black\par`));
    const next = await text.retain(await storage.append(black), black.length, true);
    assert.equal((await text.paragraphBox(next, 0))?.borders.top?.color, "000000");
    assert.equal((await text.paragraphBox(snapshot, 1))?.borders.top?.color.toLowerCase(), "1e50b4");
    assert.deepEqual(new Uint8Array(await storage.read(position, bytes.length)), bytes);
  } finally {await storage.close(); await fs.destroy();}
});

it("does not apply other border kinds' color to the selected paragraph edge", async () => {
  for (const selector of ["chbrdr", "clbrdrt", "clbrdrb", "clbrdrl", "clbrdrr", "pgbrdrt", "pgbrdrb", "pgbrdrl", "pgbrdrr", "brdrbtw", "brdrbar"]) {
    const source = controlSource(String.raw`\pard\brdrt\brdrs\brdrw20\brdrcf1` + "\\" + selector + String.raw`\brdrcf0 Blue\par`);
    assert.deepEqual(inspect(await convert(source, "docx", "sync"), "docx"), [{text: "Blue", properties: {top: edge("1E50B4")}}], selector);
  }
});

it("keeps explicit black and automatic border colors equivalent", async () => {
  const source = colored.rtf.replace(String.raw`\red30\green80\blue180`, String.raw`\red0\green0\blue0`);
  assert.deepEqual(inspect(await convert(source, "docx", "sync"), "docx"), cases.find(c => c.name === "docx-top")!.paragraphs);
});

it("keeps text color independent from border color", async () => {
  const source = controlSource(String.raw`\pard\brdrt\brdrs\brdrw20\brdrcf0\cf1 Blue text\par`);
  const page = PdfDocument.load(await convert(source, "pdf", "sync")).getPage(0).evaluateDisplayList();
  assert.equal(page.paths.length, 1);
  assert.deepEqual(page.paths[0]!.strokeColor, {r: 0, g: 0, b: 0});
  for (const glyph of page.glyphs) for (const [component, expected] of Object.entries({r: 30 / 255, g: 80 / 255, b: 180 / 255}))
    assert.ok(Math.abs(glyph.color![component as "r" | "g" | "b"] - expected) < 0.000001);
});

for (const route of ["sync", "command"] as const) it(`retains border color independently of width, distance, and other sides (${route})`, async () => {
  const source = controlSource(String.raw`\pard\brdrt\brdrs\brdrw80\brsp80\brdrcf1\brdrb\brdrs\brdrw20\brsp0\brdrcf0 Two\par`);
  assert.deepEqual(inspect(await convert(source, "docx", route), "docx"), [{text: "Two", properties: {
    top: {...edge("1E50B4"), sz: "32", space: "4"}, bottom: edge("000000")
  }}]);
});
