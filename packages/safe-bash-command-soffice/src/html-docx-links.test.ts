import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./html-docx-link-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM DOCX exports and PDF rereads,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with pinned fonts.
// Archive SHA-256: 356706a83454a408fce761852217c08bcdb9f5982eded68e2861e058a645b88c.
// Fragment destinations include the reference's complex HYPERLINK fields;
// compare effective targets and labels, not its choice of field encoding.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const textOf = (node: XmlElement) => [...elements(node)].filter(child => child.name === "w:t").map(child => child.text).join("");
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get("word/document.xml"))))];
  const relationships = parts.has("word/_rels/document.xml.rels") ? parseXml(decode(parts.get("word/_rels/document.xml.rels"))).children : [];
  assert.equal(new Set(relationships.map(node => attr(node, "Id"))).size, relationships.length);
  const links = nodes.filter(node => node.name === "w:hyperlink").map(node => {
    const relationship = relationships.find(relationship => attr(relationship, "Id") === attr(node, "r:id"));
    assert.ok(relationship);
    assert.equal(attr(relationship, "Type"), "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink");
    assert.equal(attr(relationship, "TargetMode"), "External");
    return {uri: attr(relationship, "Target"), text: textOf(node)};
  });
  assert.equal(relationships.filter(node => attr(node, "Type")?.endsWith("/hyperlink")).length, links.length);
  return {nodes, relationships, links, text: nodes.filter(node => node.name === "w:p").map(textOf)};
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};

for (const sample of cases) it(`preserves recorded HTML DOCX link ownership: ${sample.name}`, () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const result = runSofficeCliSync(["--headless", "--convert-to", "docx", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {links, text, nodes} = inspect(files.get("/input.docx")!);
  assert.deepEqual(links, sample.links);
  assert.deepEqual(text, sample.text);
  if (sample.name === "bold-label") {
    const link = nodes.find(node => node.name === "w:hyperlink")!;
    assert.deepEqual(link.children.map(run => ({text: textOf(run), bold: [...elements(run)].some(node => node.name === "w:b")})),
      [{text: "Tar", bold: false}, {text: "get", bold: true}]);
  }
  assert.deepEqual(input, original);
  assert.deepEqual([...files.keys()].sort(), ["/input.docx", "/input.html"]);
});

it("reopens adjacent DOCX links with their exact clickable PDF labels", () => {
  const sample = cases.find(sample => sample.name === "adjacent-links")!;
  const files = new Map([["/input.html", encode(sample.html)]]);
  const result = runSofficeCliSync(["--convert-to", "docx", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/input.docx")!.slice();
  const reread = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(reread.exitCode, 0, reread.stderr);
  const display = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), sample.text.join(""));
  assert.deepEqual(display.annotations.map(annotation => annotation.uri), sample.links.map(link => link.uri));
  assert.deepEqual(display.annotations.map(annotation => display.glyphs.filter(glyph => {
    const x = (glyph.bbox[0] + glyph.bbox[2]) / 2, y = (glyph.bbox[1] + glyph.bbox[3]) / 2;
    return x > annotation.rect[0] && x < annotation.rect[2] && y > annotation.rect[1] && y < annotation.rect[3];
  }).map(glyph => glyph.unicode).join("")), sample.links.map(link => link.text));
  assert.deepEqual(files.get("/input.docx"), output);
});

for (const route of ["async", "file", "command"] as const) it(`retains HTML DOCX links through ${route}`, async () => {
  const sample = cases.find(sample => sample.name === (route === "command" ? "cell" : "adjacent-links"))!;
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.htm", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "docx", "/input.htm"];
  try {
    await writeFuseFile(fs, "/input.htm", input);
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0);
    const {links, text} = inspect(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
    assert.deepEqual(links, sample.links);
    assert.deepEqual(text, sample.text);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.htm"), original);
    assert.deepEqual(route === "async" ? [...files.keys()].sort() : (await readFuseDirectory(fs, "/")).map(entry => "/" + decode(entry.name)).sort(), ["/input.docx", "/input.htm"]);
  } finally {await fs.destroy();}
});

it("scopes repeated labels to their spans and shares relationships with heading styles", () => {
  const uri = 'https://example.org/report?q="A&B"#details';
  const files = new Map([["/input.html", encode('<h2>Same <a href="https://example.org/report?q=&quot;A&amp;B&quot;#details"><i style="color:#123456;font-size:18pt">Same</i></a> Same</h2><p><a href="https://example.org/report">Same</a> Same <a href="https://example.org/report">Same</a></p><table><tr><td>Same</td><td><a href="https://example.org/report">Same</a></td></tr></table>')]]);
  const result = runSofficeCliSync(["--convert-to", "docx", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {nodes, links, text, relationships} = inspect(files.get("/input.docx")!);
  assert.deepEqual(links, [uri, ...Array<string>(3).fill("https://example.org/report")].map(uri => ({uri, text: "Same"})));
  assert.deepEqual(text, ["Same Same Same", "Same Same Same", "Same", "Same"]);
  const paragraphs = nodes.filter(node => node.name === "w:p");
  assert.deepEqual(paragraphs.map(node => node.children.filter(child => child.name === "w:hyperlink").map(textOf)), [["Same"], ["Same", "Same"], [], ["Same"]]);
  const properties = [...elements(nodes.find(node => node.name === "w:hyperlink")!)];
  assert.ok(properties.some(node => node.name === "w:i"));
  assert.ok(properties.some(node => node.name === "w:color" && attr(node, "w:val") === "123456"));
  assert.ok(properties.some(node => node.name === "w:sz" && attr(node, "w:val") === "36"));
  assert.equal(relationships.filter(node => attr(node, "Type")?.endsWith("/styles")).length, 1);
});

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`keeps HTML link output atomic on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel link conversion"), handles = new Set<unknown>();
  const input = encode(cases.find(sample => sample.name === "adjacent-links")!.html), previous = encode("previous DOCX");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.html", input); await writeFuseFile(backing, "/input.docx", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.html"], {
      filesystem: fs, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: input.length - 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
      stderr: sinks.stderr, stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}
    }), failure === "cancel" ? reason : {name: "RangeError"});
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.html"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.html"]);
  } finally {await backing.destroy();}
});
