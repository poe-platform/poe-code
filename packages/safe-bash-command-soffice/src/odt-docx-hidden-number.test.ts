import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const reference = JSON.parse(readFileSync(new URL("./fixtures/odt-docx-hidden-number/reference.json", import.meta.url), "utf8")) as {
  cases: {id: string; sha256: string; font: string; paragraphs: string[]}[];
};

// Saved WASM DOCX exports flatten numeric fields to their cached values, except
// hidden setters. Compare the whole body so skipping a setter cannot eat a getter.
for (const expected of reference.cases) it(`preserves numeric variable visibility (${expected.id})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-hidden-number/${expected.id}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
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
    const body = [...elements(parseXml(decode(readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx")).get("word/document.xml"))))];
    assert.deepEqual(body.filter(node => node.localName === "p").map(paragraph =>
      [...elements(paragraph)].filter(node => node.localName === "t").map(node => node.text).join("")), expected.paragraphs);
    assert.equal(body.some(node => ["fldChar", "instrText", "fldSimple", "bookmarkStart", "bookmarkEnd"].includes(node.localName)), false);
    for (const run of body.filter(node => node.localName === "r")) {
      const nodes = [...elements(run)];
      if (!nodes.some(node => node.localName === "t" && node.text)) continue;
      assert.equal(attr(nodes.find(node => node.localName === "rFonts")!, "ascii"), expected.font);
      assert.equal(attr(nodes.find(node => node.localName === "sz")!, "val"), "36");
      assert.equal(attr(nodes.find(node => node.localName === "color")!, "val"), "3466A3");
    }
  } finally {await fs.destroy();}
});
