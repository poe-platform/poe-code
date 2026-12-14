import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
// Writer border values recorded from Matbee LibreOffice WASM 2.7.2.
const cases = [
  {name: "none", line: "", border: undefined},
  {name: "empty", line: "<a:ln/>", border: undefined},
  {name: "no-fill", line: '<a:ln w="38100"><a:noFill/></a:ln>', border: undefined},
  ...[
    {name: "zero", width: 0, color: "000000", border: undefined},
    {name: "half", width: 6350, color: "000000", border: "0.51pt solid #000000"},
    {name: "one", width: 12700, color: "000000", border: "0.99pt solid #000000"},
    {name: "three", width: 38100, color: "000000", border: "3.00pt solid #000000"},
    {name: "red", width: 38100, color: "D02030", border: "3.00pt solid #d02030"},
    {name: "dashed", width: 38100, color: "D02030", border: "3.00pt solid #d02030"},
    {name: "transparent", width: 38100, color: "D02030", border: "3.00pt solid #d02030"}
  ].map(test => ({...test, line: `<a:ln w="${test.width}"><a:solidFill><a:srgbClr val="${test.color}">${test.name === "transparent" ? '<a:alpha val="0"/>' : ""}</a:srgbClr></a:solidFill><a:prstDash val="${test.name === "dashed" ? "dash" : "solid"}"/></a:ln>`}))
];
type Case = {name: string; line: string; border: string | undefined};
async function source(test: Case, mixed = false) {
  const entries = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-image-transform-plain.docx", import.meta.url))));
  let xml = decode(entries.get("word/document.xml"));
  xml = xml.replace("</pic:spPr>", `${test.line}</pic:spPr>`);
  if (mixed) xml = xml.replace("<w:drawing>", "<w:t>Inline</w:t><w:drawing>");
  entries.set("word/document.xml", new TextEncoder().encode(xml));
  return createStoredZipArchive(Object.fromEntries(entries));
}
function inspect(output: Uint8Array, input: Uint8Array, test: Case) {
  const entries = readZipArchiveEntries(output), nodes = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const frames = nodes.filter(node => node.localName === "frame");
  assert.equal(frames.length, 1);
  const frame = frames[0]!;
  assert.equal(attr(frame, "width"), "72pt"); assert.equal(attr(frame, "height"), "36pt");
  assert.equal(attr(frame, "anchor-type"), "as-char");
  assert.equal(attr(frame, "transform"), undefined);
  const graphic = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
  const properties = graphic.children.find(node => node.localName === "graphic-properties")!;
  assert.equal(attr(properties, "border"), test.border);
  assert.equal(properties.attributes.find(attribute => attribute.localName === "border")?.name, test.border ? "fo:border" : undefined);
  assert.equal(attr(graphic, "parent-style-name"), "Graphics");
  assert.equal(attr(properties, "stroke"), undefined);
  assert.equal(attr(properties, "vertical-pos"), "top"); assert.equal(attr(properties, "vertical-rel"), "baseline");
  assert.deepEqual(["left", "top", "right", "bottom"].map(side => attr(properties, `margin-${side}`)), ["9.05pt", "0pt", "9.05pt", "0pt"]);
  const image = frame.children.find(node => node.localName === "image")!;
  const original = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
  assert.deepEqual(entries.get(attr(image, "href")!), original);
  const text = nodes.flatMap(node => node.content.filter(part => part.kind === "text").map(part => part.text)).join("");
  assert.equal(text, decode(readZipArchiveEntries(input).get("word/document.xml")).includes("Inline") ? "BeforeInlineAfter" : "BeforeAfter");
}
for (const test of cases) it(`preserves editable unrotated picture borders: ${test.name}`, async () => {
  const input = await source(test), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, test);
  assert.deepEqual(input, original);
});
it("retains picture borders in mixed text/image runs", async () => {
  const test = cases[7]!, input = await source(test, true), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, test);
});
it("changes only the graphic border in the ODT package", async () => {
  const outputs = [];
  for (const test of [cases[0]!, cases[7]!]) {
    const files = new Map([["/source.docx", await source(test)]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const entries = readZipArchiveEntries(files.get("/source.odt")!);
    for (const name of ["content.xml", "styles.xml"])
      entries.set(name, new TextEncoder().encode(decode(entries.get(name)).replace(' fo:border="3.00pt solid #d02030"', "")));
    outputs.push(entries);
  }
  assert.deepEqual(outputs[1], outputs[0]);
});
for (const change of [
  ['<a:xfrm>', '<a:xfrm rot="1800000">'],
  ['</pic:spPr>', '<a:effectLst><a:softEdge rad="25400"/></a:effectLst></pic:spPr>'],
  ['</pic:spPr>', '<a:effectLst><a:outerShdw dist="25400"><a:srgbClr val="000000"/></a:outerShdw></a:effectLst></pic:spPr>']
]) it(`keeps Writer borders out of Draw pictures: ${change[1]}`, async () => {
  const entries = readZipArchiveEntries(await source(cases[7]!));
  entries.set("word/document.xml", new TextEncoder().encode(decode(entries.get("word/document.xml")).replace(change[0]!, change[1]!)));
  const files = new Map([["/source.docx", createStoredZipArchive(Object.fromEntries(entries))]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml"))))];
  const properties = nodes.find(node => node.localName === "graphic-properties")!;
  assert.equal(attr(properties, "border"), undefined);
});
for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`keeps border ODT IO bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const test = cases[7]!, input = await source(test), saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, injected = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('fo:border=')) {
      if (mode === "storage") {injected = true; throw failure;}
      if (mode === "cancel storage") {injected = true; controller.abort(failure);}
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {
      filesystem: fs, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, ...io
    });
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(await readFuseFile(backing, "/source.odt"), input, test);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "cancel storage" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") assert.ok(opened > 0);
    if (mode === "storage" || mode === "cancel storage") assert.ok(injected);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
for (const [width, color] of [
  ["-1", "D02030"], ["20116801", "D02030"], ["NaN", "D02030"],
  ["1.5", "D02030"], ["9".repeat(65), "D02030"], ["38100", "GGGGGG"]
]) it(`rejects malformed picture borders without replacing output: ${width} ${color}`, async () => {
  const input = await source({name: "invalid", border: undefined, line: `<a:ln w="${width}"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:ln>`});
  const saved = new TextEncoder().encode("previous ODT"), files = new Map([["/source.docx", input], ["/source.odt", saved]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Invalid DOCX picture"), result.stderr);
  assert.deepEqual(files.get("/source.odt"), saved);
  assert.deepEqual(files.get("/source.docx"), input);
});
