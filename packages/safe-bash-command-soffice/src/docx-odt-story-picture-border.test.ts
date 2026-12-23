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
// Reuse the same reduced two-page header/footer/alpha fixtures.
const source = (kind: string, test: Case, narrow = false) => {
  const entries = readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-picture-shadow/${kind}.docx`, import.meta.url))));
  const path = `word/audit-${kind === "alpha" ? "header" : kind}.xml`;
  entries.set(path, encode(decode(entries.get(path)).replace("</pic:spPr>", `${test.line}</pic:spPr>`)));
  if (narrow) entries.set("word/document.xml", encode(decode(entries.get("word/document.xml")).replace('w:w="12240"', 'w:w="5680"')));
  return createStoredZipArchive(Object.fromEntries(entries));
};
// Recorded LibreOffice WASM 2.7.2 borders: .51pt, .99pt, 3pt; dash and alpha
// intentionally import as solid opaque borders on unrotated Writer pictures.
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
  assert.equal(attr(frame, "width"), "48pt"); assert.equal(attr(frame, "height"), "24pt");
  assert.equal(attr(frame, "anchor-type"), "as-char");
  assert.equal(attr(frame, "name"), "Picture 1");
  const style = styles.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
  assert.equal(attr(style, "family"), "graphic");
  assert.equal(attr(style, "parent-style-name"), "Graphics");
  const properties = style.children.find(node => node.localName === "graphic-properties")!;
  for (const [name, value] of Object.entries({"margin-left": "0pt", "margin-right": "0pt", "margin-top": "0pt", "margin-bottom": "0pt", "vertical-pos": "top", "vertical-rel": "baseline"})) assert.equal(attr(properties, name), value, name);
  assert.equal(attr(properties, "border"), test.border);
  assert.equal(properties.attributes.find(attribute => attribute.localName === "border")?.name, test.border ? "fo:border" : undefined);
  assert.equal(attr(properties, "stroke"), undefined);
  assert.equal(attr(properties, "shadow"), undefined);
  assert.equal(attr(frame, "transform"), undefined);
  const image = frame.children.find(node => node.localName === "image")!;
  const original = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
  assert.deepEqual(entries.get(attr(image, "href")!), original);
  assert.deepEqual(content.filter(node => node.localName === "p").map(text), ["Page 1", "Page 2"]);
  assert.ok(content.some(node => attr(node, "break-before") === "page"));
  assert.equal(styles.filter(node => node.localName === "master-page").length, 1);
}
for (const kind of ["header", "footer", "alpha"]) for (const test of cases)
it(`retains editable ${kind} picture ${test.name} border with original pixels and flow`, async () => {
  const input = source(kind, test), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/output/source.odt")!, input, kind === "alpha" ? "header" : kind, test);
  assert.deepEqual(input, original);
});
for (const kind of ["header", "footer", "alpha"]) for (const narrow of [false, true])
it(`changes only the editable ${kind} frame border${narrow ? " on a narrow page" : ""}`, async () => {
  const outputs = [];
  for (const test of [cases[0]!, cases[7]!]) {
    const input = source(kind, test, narrow), files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = files.get("/source.odt")!;
    inspect(output, input, kind === "alpha" ? "header" : kind, test);
    const entries = readZipArchiveEntries(output);
    for (const path of ["styles.xml", "content.xml"])
      entries.set(path, encode(decode(entries.get(path)).replace(' fo:border="3.00pt solid #d02030"', "")));
    outputs.push(entries);
  }
  assert.deepEqual(outputs[1], outputs[0]);
});
for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage", "publish"] as const) it(`keeps border-story ODT IO bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source("footer", cases[7]!), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", borderWritten = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('fo:border=')) {
      borderWritten = true;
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
      inspect(output, input, "footer", cases[7]!);
      const files = new Map([["/source.docx", input]]);
      assert.equal((await runSofficeCli(args, files)).exitCode, 0);
      assert.deepEqual(output, files.get("/source.odt"));
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "cancel storage" || mode === "publish" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") {assert.ok(opened > 0); assert.ok(borderWritten);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
