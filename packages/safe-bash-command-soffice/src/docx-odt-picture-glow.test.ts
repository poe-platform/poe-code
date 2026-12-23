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
// Editable glow properties recorded from Matbee LibreOffice WASM 2.7.2.
const glows = [
  {name: "zero", rad: 0, radius: "0mm", alpha: 50000},
  {name: "half", rad: 6350, radius: "0.18mm", alpha: 50000},
  {name: "two", rad: 25400, radius: "0.71mm", alpha: 50000},
  {name: "four", rad: 50800, radius: "1.41mm", alpha: 100000},
  {name: "transparent", rad: 50800, radius: "1.41mm", alpha: 0}
].map(test => ({...test, effect: `<a:glow rad="${test.rad}"><a:srgbClr val="D02030"><a:alpha val="${test.alpha}"/></a:srgbClr></a:glow>`}));
type Case = {name: string; rotation: number; effect?: string; radius?: string; alpha?: number};
const cases: Case[] = [
  {name: "none", rotation: 30}, {name: "empty", rotation: 30, effect: ""},
  ...glows.map(test => ({...test, rotation: 30})),
  {...glows[2]!, name: "ninety-two", rotation: 90},
  ...glows.map(test => ({...test, name: `unrotated-${test.name}`, rotation: 0}))
];
async function source(test: Case, mixed = false) {
  const entries = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-image-transform-plain.docx", import.meta.url))));
  let xml = decode(entries.get("word/document.xml"));
  xml = xml.replace("<a:xfrm>", `<a:xfrm rot="${test.rotation * 60000}">`);
  if (test.effect !== undefined) xml = xml.replace("</pic:spPr>", `<a:effectLst>${test.effect}</a:effectLst></pic:spPr>`);
  if (mixed) xml = xml.replace("<w:drawing>", "<w:t>Inline</w:t><w:drawing>");
  entries.set("word/document.xml", new TextEncoder().encode(xml));
  return createStoredZipArchive(Object.fromEntries(entries));
}
function inspect(output: Uint8Array, input: Uint8Array, test: Case) {
  const entries = readZipArchiveEntries(output), nodes = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const frames = nodes.filter(node => node.localName === "frame");
  assert.equal(frames.length, 1);
  const frame = frames[0]!;
  assert.equal(attr(frame, "width"), test.rotation ? "25.41mm" : "72pt"); assert.equal(attr(frame, "height"), test.rotation ? "12.71mm" : "36pt");
  assert.equal(attr(frame, "anchor-type"), "as-char");
  assert.equal(attr(frame, "transform"), test.rotation === 30 ? "rotate (-0.5235987755982988) translate (18pt 3.552713678800501e-15pt)" : test.rotation === 90 ? "rotate (-1.5707963267948966) translate (36pt 0pt)" : undefined);
  const graphic = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
  const properties = graphic.children.find(node => node.localName === "graphic-properties")!;
  const glow = Boolean(test.rotation && test.radius !== undefined);
  assert.equal(attr(properties, "glow-radius"), glow ? test.radius : undefined);
  assert.equal(attr(properties, "glow-color"), glow ? "#d02030" : undefined);
  assert.equal(attr(properties, "glow-transparency"), glow ? `${100 - test.alpha! / 1000}%` : undefined);
  for (const name of ["glow-radius", "glow-color", "glow-transparency"])
    assert.equal(properties.attributes.find(attribute => attribute.localName === name)?.name, glow ? `loext:${name}` : undefined);
  assert.equal(attr(graphic, "parent-style-name"), test.rotation ? undefined : "Graphics");
  assert.equal(attr(properties, "run-through"), test.rotation ? "foreground" : undefined);
  assert.equal(attr(properties, "vertical-pos"), "top"); assert.equal(attr(properties, "vertical-rel"), "baseline");
  assert.equal(attr(properties, "softedge-radius"), undefined);
  assert.deepEqual(["left", "top", "right", "bottom"].map(side => attr(properties, `margin-${side}`)), test.rotation === 30 ? ["4.85pt", "0pt", "4.9pt", "0pt"] : ["9.05pt", "0pt", "9.05pt", "0pt"]);
  assert.equal(attr(properties, "shadow"), undefined);
  const image = frame.children.find(node => node.localName === "image")!;
  const original = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
  assert.deepEqual(entries.get(attr(image, "href")!), original);
  const text = nodes.flatMap(node => node.content.filter(part => part.kind === "text").map(part => part.text)).join("");
  assert.equal(text, decode(readZipArchiveEntries(input).get("word/document.xml")).includes("Inline") ? "BeforeInlineAfter" : "BeforeAfter");
}
for (const test of cases) it(`preserves rotated picture glow and Writer negative controls: ${test.name}`, async () => {
  const input = await source(test), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, test);
  assert.deepEqual(input, original);
});
it("retains rotated glow in mixed text/image runs", async () => {
  const test = cases[4]!, input = await source(test, true), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, test);
});
for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`keeps glow ODT IO bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const test = cases[4]!, input = await source(test), saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, injected = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('loext:glow-radius=')) {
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
for (const [radius, color] of [
  ["-1", '<a:srgbClr val="D02030"/>'], ["27273042316901", '<a:srgbClr val="D02030"/>'],
  ["NaN", '<a:srgbClr val="D02030"/>'], ["1.5", '<a:srgbClr val="D02030"/>'],
  ["9".repeat(65), '<a:srgbClr val="D02030"/>'], ["25400", '<a:srgbClr val="GGGGGG"/>'],
  ["25400", '<a:srgbClr val="D02030"><a:alpha val="100001"/></a:srgbClr>']
]) it(`rejects malformed rotated glow without replacing output: ${radius} ${color}`, async () => {
  const input = await source({name: "invalid", rotation: 30, effect: `<a:glow rad="${radius}">${color}</a:glow>`});
  const saved = new TextEncoder().encode("previous ODT"), files = new Map([["/source.docx", input], ["/source.odt", saved]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Invalid DOCX picture"), result.stderr);
  assert.deepEqual(files.get("/source.odt"), saved);
  assert.deepEqual(files.get("/source.docx"), input);
});
