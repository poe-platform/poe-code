import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {return node.localName === "s" ? " " : node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");}
// Reduced original two-page fixtures, retaining defaults and the Normal style.
const cases = [
  {name: "plain"},
  {name: "zero", distance: 0, direction: 0, x: "0mm", y: "0mm", opacity: 100},
  {name: "transparent", direction: 0, x: "2.12mm", y: "0mm", opacity: 0},
  {name: "right", direction: 0, x: "2.12mm", y: "0mm"},
  {name: "down", direction: 5400000, x: "0mm", y: "2.12mm"},
  {name: "left", direction: 10800000, x: "-2.12mm", y: "0mm", color: "D02030", opacity: 75}
];
type Case = typeof cases[number];
const source = (kind: string, test: Case) => {
  const entries = readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-picture-shadow/${kind}.docx`, import.meta.url))));
  const path = `word/audit-${kind === "alpha" ? "header" : kind}.xml`;
  if (test.direction !== undefined) entries.set(path, encode(decode(entries.get(path)).replace("</pic:spPr>",
    `<a:effectLst><a:outerShdw blurRad="0" dist="${test.distance ?? 76200}" dir="${test.direction}" algn="ctr" rotWithShape="0"><a:srgbClr val="${test.color ?? "000000"}"><a:alpha val="${(test.opacity ?? 50) * 1000}"/></a:srgbClr></a:outerShdw></a:effectLst></pic:spPr>`)));
  return createStoredZipArchive(Object.fromEntries(entries));
};
// Recorded @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev 24.8.8.0.0.
// All five effects retain Draw identity, including zero distance/opacity.
// Reference frames are 0.6669in x 0.3335in (16.94mm x 8.47mm at ODF mm100
// precision); plain frames remain 48pt x 24pt. Metadata plus these dimensions
// reread with zero differing pixels on both pages in all ten story diagnostics.
function inspect(output: Uint8Array, input: Uint8Array, kind: string, test: Case) {
  const entries = readZipArchiveEntries(output);
  const styles = [...elements(parseXml(decode(entries.get("styles.xml")), {retainContent: true}))];
  const content = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const story = styles.find(node => node.localName === kind)!;
  assert.ok(story);
  assert.equal(text(story), `${kind === "header" ? "Header" : "Footer"} textAfter`);
  const frames = [...elements(story)].filter(node => node.localName === "frame");
  assert.equal(frames.length, 1);
  assert.equal(content.filter(node => node.localName === "frame").length, 0);
  const frame = frames[0]!;
  assert.equal(attr(frame, "width"), test.direction === undefined ? "48pt" : "16.94mm"); assert.equal(attr(frame, "height"), test.direction === undefined ? "24pt" : "8.47mm");
  assert.equal(attr(frame, "anchor-type"), "as-char");
  assert.equal(attr(frame, "name"), "Picture 1");
  const style = styles.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
  assert.equal(attr(style, "family"), "graphic");
  assert.equal(attr(style, "parent-style-name"), test.direction === undefined ? "Graphics" : undefined);
  const properties = style.children.find(node => node.localName === "graphic-properties")!;
  for (const [name, value] of Object.entries({"margin-left": "0pt", "margin-right": "0pt", "margin-top": "0pt", "margin-bottom": "0pt", "vertical-pos": "top", "vertical-rel": "baseline"})) assert.equal(attr(properties, name), value, name);
  assert.equal(attr(properties, "shadow"), test.direction === undefined ? undefined : "visible");
  assert.equal(attr(properties, "shadow-offset-x"), test.x);
  assert.equal(attr(properties, "shadow-offset-y"), test.y);
  assert.equal(attr(properties, "shadow-color"), test.direction === undefined ? undefined : `#${(test.color ?? "000000").toLowerCase()}`);
  assert.equal(attr(properties, "shadow-opacity"), test.direction === undefined ? undefined : `${test.opacity ?? 50}%`);
  assert.equal(attr(properties, "shadow-blur"), test.direction === undefined ? undefined : "0mm");
  assert.equal(attr(properties, "run-through"), test.direction === undefined ? undefined : "foreground");
  assert.equal(attr(frame, "transform"), undefined);
  const image = frame.children.find(node => node.localName === "image")!;
  const original = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
  assert.deepEqual(entries.get(attr(image, "href")!), original);
  assert.deepEqual(content.filter(node => node.localName === "p").map(text), ["Page 1", "Page 2"]);
  assert.ok(content.some(node => attr(node, "break-before") === "page"));
  assert.equal(styles.filter(node => node.localName === "master-page").length, 1);
}
for (const kind of ["header", "footer", "alpha"]) for (const test of kind === "alpha" ? [cases[0]!, cases[3]!] : cases)
it(`retains editable ${kind} picture ${test.name} shadow with original pixels and flow`, async () => {
  const input = source(kind, test), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/output/source.odt")!, input, kind === "alpha" ? "header" : kind, test);
  assert.deepEqual(input, original);
});
for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage", "publish"] as const) it(`keeps shadow-story ODT IO bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source("footer", cases[3]!), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", shadowWritten = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('draw:shadow="visible"')) {
      shadowWritten = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (mode === "cancel") controller.abort(failure);
      if (mode === "publish") throw failure;
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {
      filesystem: fs, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, ...io
    });
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      const output = await readFuseFile(backing, "/source.odt");
      inspect(output, input, "footer", cases[3]!);
      const files = new Map([["/source.docx", input]]);
      assert.equal((await runSofficeCli(args, files)).exitCode, 0);
      assert.deepEqual(output, files.get("/source.odt"));
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "cancel storage" || mode === "publish" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") {assert.ok(opened > 0); assert.ok(shadowWritten);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
