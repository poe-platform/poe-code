import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-docx-header-chapter/reference.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.odt", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.docx"]);
    return readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx"));
  } finally {await fs.destroy();}
}

for (const expected of reference.cases) it(`preserves live header chapter fields (${expected.id})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-header-chapter/${expected.id}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const parts = await convert(input);
  const xml = (name: string) => {assert.ok(parts.has(name), name); return [...elements(parseXml(decode(parts.get(name))))];};
  const body = xml("word/document.xml");
  const paragraphs = body.filter(node => node.localName === "p");
  assert.deepEqual(paragraphs.map(node => [...elements(node)].filter(n => n.localName === "t").map(n => n.text).join("")), expected.paragraphs);
  const relationships = xml("word/_rels/document.xml.rels");
  const headers = body.filter(node => node.localName === "headerReference");
  assert.ok(headers.length);
  for (const header of headers) {
    const relation = relationships.find(node => attr(node, "Id") === attr(header, "id"))!;
    assert.ok(attr(relation, "Type")?.endsWith("/header"));
    const path = `word/${attr(relation, "Target")}`;
    assert.ok(xml("[Content_Types].xml").some(node => attr(node, "PartName") === `/${path}`));
    const story = xml(path);
    assert.deepEqual(story.filter(node => node.localName === "instrText").map(node => node.text), expected.instructions);
    assert.deepEqual(story.filter(node => node.localName === "fldChar").map(node => attr(node, "fldCharType")), expected.instructions.flatMap(() => ["begin", "separate", "end"]));
    assert.ok(!story.some(node => attr(node, "fldLock") !== undefined || node.localName === "fldSimple"));
    assert.equal(story.filter(node => node.localName === "t").map(node => node.text).join(""), expected.pages.at(-1));
  }
  if (expected.level) {
    assert.ok(relationships.some(node => attr(node, "Type")?.endsWith("/styles") && attr(node, "Target") === "styles.xml"));
    const styles = xml("word/styles.xml");
    for (const index of [expected.level - 1, expected.level + 2]) {
      const styleId = attr([...elements(paragraphs[index]!)].find(node => node.localName === "pStyle")!, "val");
      const style = styles.find(node => node.localName === "style" && attr(node, "styleId") === styleId);
      assert.ok(style);
      assert.equal(attr(style.children.find(node => node.localName === "name")!, "val")?.toLowerCase(), `heading ${expected.level}`);
    }
  }
});

it("keeps empty and adjacent styled chapter fields separate", async () => {
  const entries = readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/odt-docx-header-chapter/arial-level1.odt", import.meta.url))));
  const styles = decode(entries.get("styles.xml"))
    .replace("</office:styles>", '<style:style style:name="Emphasis" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style></office:styles>')
    .replace('<text:chapter text:display="name" text:outline-level="1">OldChapter</text:chapter>', '<text:chapter text:display="name" text:outline-level="1"/><text:span text:style-name="Emphasis"><text:chapter text:display="name" text:outline-level="2">Old &amp; Section</text:chapter></text:span>');
  entries.set("styles.xml", new TextEncoder().encode(styles));
  const parts = await convert(createStoredZipArchive(Object.fromEntries(entries)));
  const story = [...elements(parseXml(decode(parts.get("word/header1.xml"))))];
  assert.deepEqual(story.filter(node => node.localName === "fldChar").map(node => attr(node, "fldCharType")), ["begin", "separate", "end", "begin", "separate", "end"]);
  assert.deepEqual(story.filter(node => node.localName === "instrText").map(node => node.text), [" STYLEREF  1 \\* MERGEFORMAT ", " STYLEREF  2 \\* MERGEFORMAT "]);
  const run = story.find(node => node.localName === "r" && node.children.some(child => child.localName === "t" && child.text === "Delta Section"))!;
  assert.equal(attr([...elements(run)].find(node => node.localName === "b")!, "val"), "1");
  assert.equal(story.filter(node => node.localName === "t").map(node => node.text).join(""), "Header: Gamma ChapterDelta Section end.");
});

for (const mode of ["cancel publication", "output limit"] as const) it(`preserves chapter input and destination on ${mode}`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/odt-docx-header-chapter/arial-level1.odt", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("previous output");
  const scratch = new Set<unknown>();
  let publishing = false;
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.docx", previous);
    const operation = runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {
      filesystem: {...fs,
        async createAnonymous(...args) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
        async release(...args) {scratch.delete(args[1]); return fs.release(...args);},
        async publish(...args) {publishing = true; if (mode === "cancel publication") controller.abort(); return fs.publish!(...args);}
      },
      signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    await assert.rejects(operation);
    assert.equal(publishing, mode === "cancel publication");
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
  } finally {await fs.destroy();}
});
