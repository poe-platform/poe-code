import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-story-tabs/expected.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const nodes = (bytes: Uint8Array, part: string) => [...elements(parseXml(decode(readZipArchiveEntries(bytes).get(part))))];
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(value => value.localName === name)?.value;
function text(nodes: XmlElement[]) {
  return nodes.filter(node => node.localName === "r").flatMap(run => run.children)
    .map(node => node.localName === "tab" ? "\t" : node.localName === "br" ? "\n" : node.localName === "t" ? node.text : "").join("");
}
async function rtfStory(output: Uint8Array, story: string) {
  let depth = 0, storyDepth = -1, text = "";
  for await (const token of tokenizeRtf(toByteSource(output), {signal: new AbortController().signal})) {
    if (token.kind === "open") depth++;
    if (token.kind === "close") {if (depth === storyDepth) storyDepth = -1; depth--;}
    if (token.kind === "control" && token.name === story) storyDepth = depth;
    if (storyDepth < 0) continue;
    if (token.kind === "byte") text += String.fromCharCode(token.byte);
    if (token.kind === "control" && token.name === "tab") text += "\t";
    if (token.kind === "control" && token.name === "line") text += "\n";
  }
  return text;
}
async function convert(input: Uint8Array, format: "docx" | "rtf", route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", format, "--outdir", "/", "/input.odt"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), [`input.${format}`, "input.odt"].sort());
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}

// Exact inputs and compact semantic expectations recorded from actual WASM
// DOCX exports and RTF-to-DOCX rereads; no live reference tool in tests.
for (const format of ["docx", "rtf"] as const) for (const sample of recorded.cases)
it(`preserves recorded ${format} story tabs: ${sample.file}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-story-tabs/${sample.file}`, import.meta.url)));
  const output = await convert(input, format);
  if (format === "rtf") {
    assert.equal(await rtfStory(output, sample.story), sample.text);
    assert.ok(!decode(output).includes("\\deftab"), "keep RTF's default interval");
    for (const marker of ["Body marker", "Next paragraph"]) assert.ok(decode(output).includes(marker));
    return;
  }
  const story = nodes(output, `word/${sample.story}1.xml`);
  assert.equal(text(story), sample.text);
  assert.equal(story.filter(node => node.localName === "tab").length, sample.text.split("\t").length - 1);
  for (const run of story.filter(node => node.localName === "r")) {
    const properties = run.children.find(node => node.localName === "rPr")!.children;
    assert.equal(attribute(properties.find(node => node.localName === "rFonts"), "ascii"), sample.font);
    assert.equal(attribute(properties.find(node => node.localName === "sz"), "val"), "36");
    assert.equal(attribute(properties.find(node => node.localName === "color"), "val"), "3466A3");
  }
  assert.equal(text(nodes(output, "word/document.xml")), "Body markerNext paragraph");
  assert.equal(attribute(nodes(output, "word/settings.xml").find(node => node.localName === "defaultTabStop"), "val"), "1134");
});

function document(distance: string) {
  const story = '<text:p>Alpha<text:span text:style-name="Bold"><text:tab/><text:tab></text:tab></text:span>Beta<text:line-break/><text:tab/>Gamma<text:tab/></text:p>';
  return createStoredZipArchive({
    "content.xml": encode('<office:document-content><office:body><office:text><text:p>Body</text:p></office:text></office:body></office:document-content>'),
    "styles.xml": encode(`<office:document-styles><office:styles><style:default-style style:family="paragraph"><style:paragraph-properties style:tab-stop-distance="${distance}"/></style:default-style><style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style></office:styles><office:master-styles><style:master-page style:name="Standard"><style:header>${story}</style:header><style:footer>${story}</style:footer></style:master-page></office:master-styles></office:document-styles>`)
  });
}
for (const format of ["docx", "rtf"] as const) for (const [distance, twips] of [["36pt", "720"], ["72pt", "1440"]] as const)
it(`keeps ${format} story tabs through spans and line breaks with a ${distance} default`, async () => {
  const output = await convert(document(distance), format, "file");
  for (const kind of ["header", "footer"]) {
    assert.equal(format === "docx" ? text(nodes(output, `word/${kind}1.xml`)) : await rtfStory(output, kind), "Alpha\t\tBeta\n\tGamma\t");
    if (format === "docx") {
      const runs = nodes(output, `word/${kind}1.xml`).filter(node => node.localName === "r" && node.children.some(node => node.localName === "tab"));
      assert.deepEqual(runs.map(run => attribute(run.children.find(node => node.localName === "rPr")!.children.find(node => node.localName === "b"), "val")), ["1", "1", "0", "0"]);
    }
  }
  if (format === "docx") assert.equal(attribute(nodes(output, "word/settings.xml").find(node => node.localName === "defaultTabStop"), "val"), twips);
  else assert.ok(decode(output).includes(`\\deftab${twips}`));
});

for (const format of ["docx", "rtf"] as const) for (const failure of ["output limit", "cancel publication"] as const)
it(`keeps ${format} story-tab source and destination intact on ${failure}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const source = document("36pt"), original = source.slice(), previous = encode("previous output");
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    return write.call(this, position, bytes);
  });
  let opened = 0, publishing = false;
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {publishing = true; controller.abort(); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.odt", source);
    await writeFuseFile(backing, `/input.${format}`, previous);
    await assert.rejects(runSofficeFileCli(["--headless", "--convert-to", format, "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.equal(publishing, failure === "cancel publication");
    assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(source, original);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), original);
    assert.deepEqual(await readFuseFile(backing, `/input.${format}`), previous);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), [`input.${format}`, "input.odt"].sort());
  } finally {await backing.destroy();}
});
