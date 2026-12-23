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
// Shadow offsets, blur lengths and opacity recorded from Matbee LibreOffice WASM 2.7.2.
const cases = [
  {name: "none"}, {name: "empty", effect: ""},
  {name: "right", direction: 0, x: "2.12mm", y: "0mm"},
  {name: "down", direction: 5400000, x: "0mm", y: "2.12mm"},
  {name: "diagonal", direction: 2700000, x: "1.48mm", y: "1.48mm"},
  {name: "red", direction: 2700000, x: "1.48mm", y: "1.48mm", color: "d02030", opacity: 75},
  {name: "transparent", direction: 2700000, x: "1.48mm", y: "1.48mm", opacity: 0},
  {name: "left", direction: 10800000, x: "-2.12mm", y: "0mm"},
  {name: "up", direction: 16200000, x: "0mm", y: "-2.12mm"},
  {name: "defaults", direction: 0, x: "0mm", y: "0mm", opacity: 100, effect: '<a:outerShdw><a:srgbClr val="000000"/></a:outerShdw>'},
  {name: "blur-half", direction: 2700000, x: "1.48mm", y: "1.48mm", blur: 6350, radius: "0.18mm"},
  {name: "blur-one", direction: 2700000, x: "1.48mm", y: "1.48mm", blur: 12700, radius: "0.35mm"},
  {name: "blur-two", direction: 2700000, x: "1.48mm", y: "1.48mm", blur: 25400, radius: "0.71mm"},
  {name: "blur-four", direction: 2700000, x: "1.48mm", y: "1.48mm", blur: 50800, radius: "1.41mm"},
  {name: "blur-transparent", direction: 2700000, x: "1.48mm", y: "1.48mm", blur: 50800, radius: "1.41mm", opacity: 0},
  {name: "blur-centered", direction: 2700000, x: "0mm", y: "0mm", blur: 50800, radius: "1.41mm", distance: 0},
  {name: "glow", effect: '<a:glow rad="25400"><a:srgbClr val="FF0000"/></a:glow>'}
];
type Case = typeof cases[number];
async function source(test: Case, mixed = false) {
  const entries = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-image-transform-plain.docx", import.meta.url))));
  const effect = test.effect ?? (test.direction === undefined ? undefined : `<a:outerShdw blurRad="${test.blur ?? 0}" dist="${test.distance ?? 76200}" dir="${test.direction}" algn="ctr" rotWithShape="0"><a:srgbClr val="${test.color ?? "000000"}"><a:alpha val="${(test.opacity ?? 50) * 1000}"/></a:srgbClr></a:outerShdw>`);
  let xml = decode(entries.get("word/document.xml"));
  if (effect !== undefined) xml = xml.replace("</pic:spPr>", `<a:effectLst>${effect}</a:effectLst></pic:spPr>`);
  if (mixed) xml = xml.replace("<w:drawing>", "<w:t>Inline</w:t><w:drawing>");
  entries.set("word/document.xml", new TextEncoder().encode(xml));
  return createStoredZipArchive(Object.fromEntries(entries));
}
function inspect(output: Uint8Array, input: Uint8Array, test: Case) {
  const entries = readZipArchiveEntries(output), nodes = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const frames = nodes.filter(node => node.localName === "frame");
  assert.equal(frames.length, 1);
  const frame = frames[0]!;
  // Draw shadows use the same inclusive geometry as rotated pictures.
  assert.equal(attr(frame, "width"), test.direction === undefined ? "72pt" : "25.41mm"); assert.equal(attr(frame, "height"), test.direction === undefined ? "36pt" : "12.71mm");
  assert.equal(attr(frame, "anchor-type"), "as-char");
  assert.equal(attr(frame, "transform"), undefined);
  const graphic = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
  const properties = graphic.children.find(node => node.localName === "graphic-properties")!;
  const shadow = test.direction !== undefined;
  assert.equal(attr(properties, "shadow"), shadow ? "visible" : undefined);
  assert.equal(attr(properties, "shadow-offset-x"), test.x);
  assert.equal(attr(properties, "shadow-offset-y"), test.y);
  assert.equal(attr(properties, "shadow-color"), shadow ? `#${test.color ?? "000000"}` : undefined);
  assert.equal(attr(properties, "shadow-opacity"), shadow ? `${test.opacity ?? 50}%` : undefined);
  assert.equal(attr(properties, "shadow-blur"), shadow ? test.radius ?? "0mm" : undefined);
  // Transparent shadows still require Draw identity; glow/empty effects do not.
  assert.equal(attr(graphic, "parent-style-name"), shadow ? undefined : "Graphics");
  assert.equal(attr(properties, "run-through"), shadow ? "foreground" : undefined);
  assert.equal(attr(properties, "vertical-pos"), "top");
  assert.equal(attr(properties, "vertical-rel"), "baseline");
  assert.equal(attr(properties, "margin-left"), "9.05pt");
  assert.equal(attr(properties, "margin-right"), "9.05pt");
  const image = frame.children.find(node => node.localName === "image")!;
  const original = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
  assert.deepEqual(entries.get(attr(image, "href")!), original);
  const text = nodes.flatMap(node => node.content.filter(part => part.kind === "text").map(part => part.text)).join("");
  assert.equal(text, decode(readZipArchiveEntries(input).get("word/document.xml")).includes("Inline") ? "BeforeInlineAfter" : "BeforeAfter");
}
for (const test of cases) it(`preserves editable picture ${test.name} shadow and identity in ODT`, async () => {
  const input = await source(test), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, test);
  assert.deepEqual(input, original);
});
it("retains picture shadows in mixed text/image runs", async () => {
  const test = cases.find(test => test.name === "blur-two")!, input = await source(test, true), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, test);
});
for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`keeps shadow ODT IO bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = await source(cases.find(test => test.name === "blur-two")!), saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, injected = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('loext:shadow-blur=')) {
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
      inspect(await readFuseFile(backing, "/source.odt"), input, cases.find(test => test.name === "blur-two")!);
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

for (const [attributes, color] of [
  ['blurRad="-1"', '<a:srgbClr val="000000"/>'],
  ['blurRad="27273042316901"', '<a:srgbClr val="000000"/>'],
  ['blurRad="NaN"', '<a:srgbClr val="000000"/>'],
  [`blurRad="${"9".repeat(65)}"`, '<a:srgbClr val="000000"/>'],
  ['dist="-1"', '<a:srgbClr val="000000"/>'],
  ['dir="NaN"', '<a:srgbClr val="000000"/>'],
  [`dist="${"9".repeat(65)}"`, '<a:srgbClr val="000000"/>'],
  ['', '<a:srgbClr val="GGGGGG"/>'],
  ['', '<a:srgbClr val="000000"><a:alpha val="100001"/></a:srgbClr>']
]) it(`rejects malformed picture shadow without replacing output: ${attributes} ${color}`, async () => {
  const input = await source({name: "invalid", effect: `<a:outerShdw ${attributes}>${color}</a:outerShdw>`});
  const saved = new TextEncoder().encode("previous ODT"), files = new Map([["/source.docx", input], ["/source.odt", saved]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Invalid DOCX picture shadow"), result.stderr);
  assert.deepEqual(files.get("/source.odt"), saved);
  assert.deepEqual(files.get("/source.docx"), input);
});
