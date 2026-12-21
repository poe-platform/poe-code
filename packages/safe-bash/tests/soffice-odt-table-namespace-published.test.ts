import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "../src/commands/soffice/index.js";

test("bundled soffice retains an ODT table with an alternate namespace prefix", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode('<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:t="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><office:body><office:text><text:p>Before</text:p><t:table><t:table-row><t:table-cell><text:p>Alpha</text:p></t:table-cell><t:table-cell><text:p>Beta</text:p></t:table-cell></t:table-row><t:table-row><t:table-cell><text:p>Gamma</text:p></t:table-cell><t:table-cell><text:p>Delta</text:p></t:table-cell></t:table-row></t:table><text:p>After</text:p></office:text></office:body></office:document-content>')});
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml")));
    const body = document.children.find(node => node.localName === "body")!;
    assert.deepEqual(body.children.map(node => node.localName), ["p", "tbl", "p"]);
    const rows = body.children[1]!.children.filter(node => node.localName === "tr");
    assert.deepEqual(rows.map(row => row.children.filter(node => node.localName === "tc").map(cell => cell.children.find(node => node.localName === "p")!.children.filter(node => node.localName === "r").flatMap(run => run.children.filter(node => node.localName === "t").map(node => node.text)).join(""))), [["Alpha", "Beta"], ["Gamma", "Delta"]]);
  } finally {await fs.destroy();}
});
