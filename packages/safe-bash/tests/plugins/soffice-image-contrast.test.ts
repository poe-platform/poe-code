import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {Shell} from "../../src/shell/index.js";
import {createMemoryFuseFileSystem} from "../../src/fs/memory/index.js";
import {readZipArchiveEntries, sofficeCommands} from "../../src/commands/soffice/index.js";

const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}

test("bundled soffice retains DOCX contrast without changing picture bytes or frame geometry", async () => {
  const input = new Uint8Array(await readFile(new URL("../../../safe-bash-command-soffice/src/fixtures/docx-image-contrast.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), shell = new Shell({fs}).use(sofficeCommands());
  try {
    await writeFuseFile(fs, "/contrast.docx", input);
    const result = await shell.exec("soffice --convert-to odt /contrast.docx");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const entries = readZipArchiveEntries(await readFuseFile(fs, "/contrast.odt"));
    const nodes = [...elements(parseXml(new TextDecoder().decode(entries.get("content.xml"))))];
    const frame = nodes.find(node => node.localName === "frame")!;
    assert.equal(attr(frame, "width"), "72pt");
    assert.equal(attr(frame, "height"), "36pt");
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
    assert.equal(attr(style.children.find(node => node.localName === "graphic-properties")!, "contrast"), "20%");
    const picture = frame.children.find(node => node.localName === "image")!;
    const original = [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("word/media/"))![1];
    assert.deepEqual(entries.get(attr(picture, "href")!), original);
  } finally {await shell.dispose(); await fs.destroy();}
});
