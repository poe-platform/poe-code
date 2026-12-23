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
// Solid Draw stroke values recorded from Matbee LibreOffice WASM 2.7.2.
type Case = {name: string; line: string; rotation: number; width?: string; color?: string; opacity?: number};
const cases: Case[] = [
  {name: "none", line: "", rotation: 30},
  {name: "empty", line: "<a:ln/>", rotation: 30},
  {name: "no-fill", line: '<a:ln w="38100"><a:noFill/></a:ln>', rotation: 30},
  ...[
    {name: "zero", emu: 0, width: "0mm", color: "000000", rotation: 30},
    {name: "half", emu: 6350, width: "0.18mm", color: "000000", rotation: 30},
    {name: "one-ninety", emu: 12700, width: "0.35mm", color: "000000", rotation: 90},
    {name: "three", emu: 38100, width: "1.06mm", color: "000000", rotation: 30},
    ...[100, 0, 25, 50, 75].map(opacity => ({name: `red-${opacity}`, emu: 38100, width: "1.06mm", color: "D02030", opacity, rotation: 30}))
  ].map(test => ({...test, line: `<a:ln w="${test.emu}"><a:solidFill><a:srgbClr val="${test.color}">${"opacity" in test ? `<a:alpha val="${test.opacity! * 1000}"/>` : ""}</a:srgbClr></a:solidFill><a:prstDash val="solid"/></a:ln>`}))
];
async function source(test: Case, mixed = false) {
  const entries = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-image-transform-plain.docx", import.meta.url))));
  let xml = decode(entries.get("word/document.xml"));
  xml = xml.replace("<a:xfrm>", `<a:xfrm rot="${test.rotation * 60000}">`);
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
  assert.equal(attr(frame, "width"), "25.41mm"); assert.equal(attr(frame, "height"), "12.71mm");
  assert.equal(attr(frame, "anchor-type"), "as-char");
  assert.equal(attr(frame, "transform"), test.rotation === 90 ? "rotate (-1.5707963267948966) translate (36pt 0pt)" : "rotate (-0.5235987755982988) translate (18pt 3.552713678800501e-15pt)");
  const graphic = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
  const properties = graphic.children.find(node => node.localName === "graphic-properties")!;
  assert.equal(attr(properties, "border"), undefined);
  assert.equal(attr(graphic, "parent-style-name"), undefined);
  assert.equal(attr(properties, "stroke"), test.width === undefined ? undefined : "solid");
  assert.equal(attr(properties, "stroke-width"), test.width);
  assert.equal(attr(properties, "stroke-color"), test.color && `#${test.color.toLowerCase()}`);
  assert.equal(attr(properties, "stroke-opacity"), test.width === undefined || (test.opacity ?? 100) === 100 ? undefined : `${test.opacity}%`);
  for (const name of ["stroke", "stroke-width", "stroke-color", "stroke-opacity"]) {
    const property = properties.attributes.find(attribute => attribute.localName === name);
    if (property) assert.equal(property.name, `${name === "stroke" ? "draw" : "svg"}:${name}`);
  }
  // Rotated Draw pictures retain foreground ordering even without a stroke.
  assert.equal(attr(properties, "run-through"), "foreground");
  assert.ok(properties.attributes.filter(attribute => attribute.localName === "run-through").length <= 1);
  assert.equal(attr(properties, "vertical-pos"), "top"); assert.equal(attr(properties, "vertical-rel"), "baseline");
  assert.deepEqual(["left", "top", "right", "bottom"].map(side => attr(properties, `margin-${side}`)), test.rotation === 90 ? ["9.05pt", "0pt", "9.05pt", "0pt"] : ["4.85pt", "0pt", "4.9pt", "0pt"]);
  const image = frame.children.find(node => node.localName === "image")!;
  const original = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
  assert.deepEqual(entries.get(attr(image, "href")!), original);
  const text = nodes.flatMap(node => node.content.filter(part => part.kind === "text").map(part => part.text)).join("");
  assert.equal(text, decode(readZipArchiveEntries(input).get("word/document.xml")).includes("Inline") ? "BeforeInlineAfter" : "BeforeAfter");
}
for (const test of cases) it(`preserves editable rotated picture strokes: ${test.name}`, async () => {
  const input = await source(test), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, test);
  assert.deepEqual(input, original);
});
it("retains picture strokes in mixed text/image runs", async () => {
  const test = cases[7]!, input = await source(test, true), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, test);
});
it("changes only stroke properties and foreground ordering in the ODT package", async () => {
  const outputs = [];
  for (const test of [cases[0]!, cases[7]!]) {
    const files = new Map([["/source.docx", await source(test)]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const entries = readZipArchiveEntries(files.get("/source.odt")!);
    for (const name of ["content.xml", "styles.xml"]) {
      let xml = decode(entries.get(name));
      for (const property of [' draw:stroke="solid"', ' svg:stroke-width="1.06mm"', ' svg:stroke-color="#d02030"', ' style:run-through="foreground"']) xml = xml.replace(property, "");
      entries.set(name, new TextEncoder().encode(xml));
    }
    outputs.push(entries);
  }
  assert.deepEqual(outputs[1], outputs[0]);
});
for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`keeps stroke ODT IO bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const test = cases[7]!, input = await source(test), saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, injected = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('draw:stroke=')) {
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
  ["-1", '<a:srgbClr val="D02030"/>'], ["20116801", '<a:srgbClr val="D02030"/>'],
  ["NaN", '<a:srgbClr val="D02030"/>'], ["1.5", '<a:srgbClr val="D02030"/>'],
  ["9".repeat(65), '<a:srgbClr val="D02030"/>'], ["38100", '<a:srgbClr val="GGGGGG"/>'],
  ...["-1", "100001", "NaN", "1.5", "9".repeat(65)].map(alpha => ["38100", `<a:srgbClr val="D02030"><a:alpha val="${alpha}"/></a:srgbClr>`])
]) it(`rejects malformed rotated strokes without replacing output: ${width} ${color}`, async () => {
  const input = await source({name: "invalid", rotation: 30, line: `<a:ln w="${width}"><a:solidFill>${color}</a:solidFill></a:ln>`});
  const saved = new TextEncoder().encode("previous ODT"), files = new Map([["/source.docx", input], ["/source.odt", saved]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Invalid DOCX picture"), result.stderr);
  assert.deepEqual(files.get("/source.odt"), saved);
  assert.deepEqual(files.get("/source.docx"), input);
});
