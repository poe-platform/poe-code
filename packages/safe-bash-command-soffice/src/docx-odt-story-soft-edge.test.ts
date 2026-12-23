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
  {name: "plain"}, {name: "empty", effect: ""},
  {name: "zero", effect: '<a:softEdge rad="0"/>', radius: "0mm"},
  {name: "half", effect: '<a:softEdge rad="6350"/>', radius: "0.18mm"},
  {name: "two", effect: '<a:softEdge rad="25400"/>', radius: "0.71mm"},
  {name: "four", effect: '<a:softEdge rad="50800"/>', radius: "1.41mm"}
];
type Case = {name: string; effect?: string; radius?: string};
const source = (kind: string, test: Case) => {
  const entries = readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-soft-edge/${kind}.docx`, import.meta.url))));
  const path = `word/audit-${kind === "alpha" ? "header" : kind}.xml`;
  if (test.effect !== undefined) entries.set(path, encode(decode(entries.get(path)).replace("</pic:spPr>", `<a:effectLst>${test.effect}</a:effectLst></pic:spPr>`)));
  return createStoredZipArchive(Object.fromEntries(entries));
};
// Recorded @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev 24.8.8.0.0.
// Radii 0, .0071, .028, .0555in round to 0, 18, 71, 141 hundredths-mm.
// Soft-edge frames, including explicit zero, are Draw shapes sized .6669in x
// .3335in (16.94mm x 8.47mm); absent/empty effects retain Writer identity.
// Reference ODT rereads match direct PDF on both pages for all 14 original
// fixtures. Metadata plus reference dimensions also made all eight opaque
// story diagnostics pixel-exact. Alpha pictures retain their transparent hole.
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
  assert.equal(attr(frame, "width"), test.radius === undefined ? "48pt" : "16.94mm"); assert.equal(attr(frame, "height"), test.radius === undefined ? "24pt" : "8.47mm");
  assert.equal(attr(frame, "anchor-type"), "as-char");
  assert.equal(attr(frame, "name"), "Picture 1");
  const style = styles.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
  assert.equal(attr(style, "family"), "graphic");
  assert.equal(attr(style, "parent-style-name"), test.radius === undefined ? "Graphics" : undefined);
  const properties = style.children.find(node => node.localName === "graphic-properties")!;
  for (const [name, value] of Object.entries({"margin-left": "0pt", "margin-right": "0pt", "margin-top": "0pt", "margin-bottom": "0pt", "vertical-pos": "top", "vertical-rel": "baseline"})) assert.equal(attr(properties, name), value, name);
  assert.equal(attr(properties, "softedge-radius"), test.radius);
  assert.equal(properties.attributes.find(attribute => attribute.localName === "softedge-radius")?.name, test.radius === undefined ? undefined : "loext:softedge-radius");
  assert.equal(attr(properties, "shadow"), undefined);
  assert.equal(attr(properties, "run-through"), test.radius === undefined ? undefined : "foreground");
  assert.equal(attr(frame, "transform"), undefined);
  const image = frame.children.find(node => node.localName === "image")!;
  const original = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
  assert.deepEqual(entries.get(attr(image, "href")!), original);
  assert.deepEqual(content.filter(node => node.localName === "p").map(text), ["Page 1", "Page 2"]);
  assert.ok(content.some(node => attr(node, "break-before") === "page"));
  assert.equal(styles.filter(node => node.localName === "master-page").length, 1);
}
for (const kind of ["header", "footer", "alpha"]) for (const test of kind === "alpha" ? [cases[0]!, cases[4]!] : cases)
it(`retains editable ${kind} picture ${test.name} soft edge with original pixels and flow`, async () => {
  const input = source(kind, test), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/output/source.odt")!, input, kind === "alpha" ? "header" : kind, test);
  assert.deepEqual(input, original);
});
for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage", "publish"] as const) it(`keeps soft-edge story ODT IO bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source("footer", cases[4]!), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", effectWritten = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('loext:softedge-radius=')) {
      effectWritten = true;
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
      inspect(output, input, "footer", cases[4]!);
      const files = new Map([["/source.docx", input]]);
      assert.equal((await runSofficeCli(args, files)).exitCode, 0);
      assert.deepEqual(output, files.get("/source.odt"));
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "cancel storage" || mode === "publish" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") {assert.ok(opened > 0); assert.ok(effectWritten);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});

for (const radius of ["-1", "27273042316901", "NaN", "1.5", "9".repeat(65)]) it(`rejects malformed story soft-edge radius without replacing output: ${radius}`, async () => {
  const input = source("header", {name: "invalid", effect: `<a:softEdge rad="${radius}"/>`});
  const saved = encode("previous ODT"), files = new Map([["/source.docx", input], ["/source.odt", saved]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Invalid DOCX picture"), result.stderr);
  assert.deepEqual(files.get("/source.odt"), saved);
  assert.deepEqual(files.get("/source.docx"), input);
});
