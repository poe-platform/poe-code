import {PagedStorage} from "@poe-code/safe-fs/storage";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";
import reference from "./fixtures/odt-docx-footer-chapter/reference.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-footer-chapter/${name}.odt`, import.meta.url)));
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
for (const expected of reference.cases) it(`preserves footer chapter names (${expected.base})`, async () => {
  const archive = await convert(fixture(expected.base));
  const body = [...elements(parseXml(decode(archive.get("word/document.xml"))))];
  assert.deepEqual(body.filter(n => n.localName === "p").map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), expected.body);
  const ref = body.find(n => n.localName === "footerReference");
  assert.ok(ref);
  const relationships = [...elements(parseXml(decode(archive.get("word/_rels/document.xml.rels"))))];
  const relationship = relationships.find(n => attr(n, "Id") === attr(ref, "r:id"));
  assert.ok(relationship);
  const footer = [...elements(parseXml(decode(archive.get(`word/${attr(relationship, "Target")}`))))];
  assert.deepEqual(footer.filter(n => n.localName === "instrText").map(n => n.text.trim()), expected.instruction ? [expected.instruction] : []);
  assert.deepEqual(footer.filter(n => n.localName === "fldChar").map(n => attr(n, "w:fldCharType")), expected.level ? ["begin", "separate", "end"] : []);
  assert.ok(!footer.some(n => attr(n, "w:fldLock") === "true"));
  assert.equal(footer.filter(n => n.localName === "t").map(n => n.text).join(""), `Footer: ${expected.cache} end.`);
  if (!expected.level) return;
  for (const run of footer.filter(n => n.localName === "r" && n.children.some(c => c.localName === "instrText" || c.localName === "t" && c.text === expected.cache))) {
    const properties = [...elements(run)];
    assert.equal(attr(properties.find(n => n.localName === "rFonts")!, "w:ascii"), expected.base.includes("arial") ? "Arial" : expected.base.includes("courier") ? "Courier New" : "Times New Roman");
    assert.equal(attr(properties.find(n => n.localName === "color")!, "w:val"), "3466A3");
  }
  const styles = [...elements(parseXml(decode(archive.get("word/styles.xml"))))];
  const style = styles.find(n => n.localName === "style" && n.children.some(c => c.localName === "name" && attr(c, "w:val") === `heading ${expected.level}`));
  assert.ok(style, "numeric STYLEREF requires the built-in heading identity");
  for (const text of expected.pages) {
    const paragraph = body.find(n => n.localName === "p" && [...elements(n)].filter(c => c.localName === "t").map(c => c.text).join("") === text);
    assert.ok(paragraph);
    assert.equal(attr([...elements(paragraph)].find(n => n.localName === "pStyle")!, "w:val"), attr(style, "w:styleId"));
  }
});
