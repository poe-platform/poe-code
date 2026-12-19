import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {Shell} from "../../src/shell/index.js";
import {createMemoryFuseFileSystem} from "../../src/fs/memory/index.js";
import {readZipArchiveEntries, sofficeCommands} from "../../src/commands/soffice/index.js";

function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}

test("bundled soffice keeps editable numeric IF fields in ODT footers", async () => {
  const input = new Uint8Array(await readFile(new URL("../../../safe-bash-command-soffice/src/fixtures/docx-odt-story-conditional/less-false-footer-complex.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), shell = new Shell({fs}).use(sofficeCommands());
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = await shell.exec("soffice --headless --convert-to odt /source.docx");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const entries = readZipArchiveEntries(await readFuseFile(fs, "/source.odt"));
    const root = parseXml(new TextDecoder().decode(entries.get("styles.xml")));
    const footer = [...elements(root)].find(node => node.name === "style:footer")!;
    const fields = [...elements(footer)].filter(node => node.name === "text:conditional-text");
    assert.equal(fields.length, 1);
    const attributes = Object.fromEntries(fields[0]!.attributes.map(attribute => [attribute.name, attribute.value]));
    assert.equal(attributes["text:condition"], "ooow:2 < 1");
    assert.equal(attributes["text:string-value-if-true"], "Approved branch");
    assert.equal(attributes["text:string-value-if-false"], "Rejected branch");
    assert.equal(fields[0]!.text, "Old result");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await shell.dispose(); await fs.destroy();}
});
