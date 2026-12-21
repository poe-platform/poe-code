import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-docx-story-smallcaps/expected.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
function inspect(output: Uint8Array, part: string) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get(part))))];
  return nodes.filter(node => node.localName === "r").map(run => {
    const properties = run.children.find(node => node.localName === "rPr")?.children ?? [];
    const property = (name: string) => properties.find(node => node.localName === name);
    const text = run.children.filter(node => node.localName === "t").map(node => node.text).join("");
    assert.ok(!property("caps") || ["0", "false", "off"].includes(attr(property("caps"), "val") ?? ""));
    return {text, smallCaps: !!property("smallCaps") && !["0", "false", "off"].includes(attr(property("smallCaps"), "val") ?? ""),
      family: attr(property("rFonts"), "ascii"), size: attr(property("sz"), "val"), color: attr(property("color"), "val"), properties};
  });
}
async function convert(input: Uint8Array, route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "docx", "--outdir", "/", "/input.odt"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    return await readFuseFile(fs, "/input.docx");
  } finally {await fs.destroy();}
}

// Recorded actual WASM properties, resolved through character styles; no live oracle.
for (const sample of recorded.cases) it(`retains recorded editable story small caps: ${sample.file}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-story-smallcaps/${sample.file}`, import.meta.url)));
  const output = await convert(input);
  for (const [part, runs] of Object.entries(sample.parts)) {
    assert.deepEqual(inspect(output, part).filter(run => run.text).map(({properties: _properties, ...run}) => run), runs);
  }
});

const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(story: string, styles = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:body><office:text><text:p>Body</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>
      <style:style style:name="On" style:family="paragraph"><style:text-properties fo:font-variant="small-caps" fo:font-size="18pt" fo:font-family="Arial" fo:color="#3466a3" fo:font-weight="bold" style:text-underline-style="solid" style:text-line-through-style="solid"/></style:style>
      <style:style style:name="Child" style:family="paragraph" style:parent-style-name="On"/>
      <style:style style:name="Small" style:family="text"><style:text-properties fo:font-variant="small-caps"/></style:style>
      <style:style style:name="Normal" style:family="text" style:parent-style-name="Small"><style:text-properties fo:font-variant="normal"/></style:style>
      <style:style style:name="Reset" style:family="text" style:parent-style-name="Normal"/>
      ${styles}</office:styles><office:master-styles><style:master-page style:name="Standard"><style:header>${story}</style:header><style:footer>${story}</style:footer></style:master-page></office:master-styles></office:document-styles>`)
  });
}

it("restores nested and inherited resets, fields and neighbors without changing letters or other properties", async () => {
  const input = document('<text:p text:style-name="Child">Mixed<text:span> Case<text:span text:style-name="Reset">Normal<text:span>Nested</text:span><text:page-number>1</text:page-number></text:span>Again<text:page-number>1</text:page-number></text:span><text:span text:style-name="Normal"/>End</text:p><text:p>Plain</text:p>');
  const output = await convert(input);
  const expected = [["Mixed Case", true], ["NormalNested", false], ["AgainEnd", true], ["Plain", false]] as const;
  for (const kind of ["header", "footer"]) {
    const runs = inspect(output, `word/${kind}1.xml`);
    assert.deepEqual(runs.flatMap(({text, smallCaps}) => [...text].map(text => [text, smallCaps])), expected.flatMap(([text, smallCaps]) => [...text].map(text => [text, smallCaps])));
    for (const run of runs.filter(run => run.text && run.text !== "Plain")) {
      assert.equal(run.family, "Arial"); assert.equal(run.size, "36"); assert.equal(run.color, "3466A3");
      for (const [name, value] of [["b", "1"], ["u", "single"], ["smallCaps", run.smallCaps ? "1" : "0"]])
        assert.equal(attr(run.properties.find(node => node.localName === name), "val"), value);
      assert.ok(run.properties.some(node => node.localName === "strike"));
    }
    assert.deepEqual(runs.filter(run => !run.text).map(run => run.smallCaps), [false, true]);
    const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get(`word/${kind}1.xml`))))];
    assert.deepEqual(nodes.filter(node => node.localName === "fldSimple").map(node => attr(node, "instr")?.trim()), ["PAGE", "PAGE"]);
  }
  assert.deepEqual(inspect(output, "word/document.xml").map(({text, smallCaps}) => [text, smallCaps]), [["Body", false]]);
});

it("keeps equivalent split spans and paragraph defaults semantically identical", async () => {
  const defaults = '<style:default-style style:family="paragraph"><style:text-properties fo:font-variant="small-caps"/></style:default-style>';
  const whole = await convert(document('<text:p>Mixed Case</text:p>', defaults));
  const split = await convert(document('<text:p>Mi<text:span>xed</text:span><text:span text:style-name="Small"> Case</text:span></text:p>', defaults));
  for (const kind of ["header", "footer"]) {
    const chars = (bytes: Uint8Array) => inspect(bytes, `word/${kind}1.xml`).flatMap(({text, properties: _properties, ...style}) => [...text].map(text => ({text, ...style})));
    assert.deepEqual(chars(split), chars(whole));
    assert.ok(chars(split).every(char => char.smallCaps));
  }
});

it("preserves long Unicode story text across bounded reads and writes", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    reads++; assert.ok(size <= 65536); return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    writes++; assert.ok(bytes.length <= 16384); return write.call(this, position, bytes);
  });
  const text = "MiXeD café🙂".repeat(1500);
  const output = await convert(document(`<text:p><text:span text:style-name="Tiny">${text}</text:span>After</text:p>`, '<style:style style:name="Tiny" style:family="text" style:parent-style-name="Small"><style:text-properties fo:font-size="1pt"/></style:style>'));
  for (const kind of ["header", "footer"]) assert.deepEqual(inspect(output, `word/${kind}1.xml`).map(({text, smallCaps}) => [text, smallCaps]), [[text, true], ["After", false]]);
  assert.ok(reads > 1 && writes > 1);
});

for (const mode of ["command", "file", "storage failure", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps story small-caps DOCX output bounded, atomic and clean (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const source = document('<text:p><text:span text:style-name="Small">Mixed Case</text:span>After</text:p>');
  const original = source.slice(), saved = encode("previous DOCX"), scratch = new Set<unknown>();
  const expected = await convert(source);
  let opened = 0, reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('<w:smallCaps w:val="1"/>')) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.odt", source); await writeFuseFile(backing, "/input.docx", saved);
    const args = ["--headless", "--convert-to", "docx", "--outdir", "/", "/input.odt"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: expected.length - 1} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(backing, "/input.docx"), expected);
    } else {
      if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "input limit" || mode === "output limit" ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);
    }
    if (mode !== "input limit") {assert.ok(reached); assert.ok(opened > 0);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(source, original);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await backing.destroy();}
});
