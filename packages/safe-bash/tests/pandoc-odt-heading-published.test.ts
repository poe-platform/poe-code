import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml} from "@poe-code/safe-fs/xml";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createPandocCommand} from "../src/commands/pandoc/index.js";

test("installed Pandoc writes a bookmark for a linked ODT heading", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/heading.md", new TextEncoder().encode("# Heading {#destination}\n\n[Jump](#destination)\n"));
    let stderr = "";
    const result = await createPandocCommand().execute({command: "pandoc",
      ...createCommandArguments(["/heading.md", "-o", "/heading.odt"]), fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const entries = readZipArchiveEntries(await readFuseFile(fs, "/heading.odt"));
    const document = parseXml(new TextDecoder().decode(entries.get("content.xml")));
    const body = document.children.find(node => node.localName === "body")!;
    const blocks = body.children.find(node => node.localName === "text")!.children;
    const heading = blocks.find(node => node.localName === "h")!;
    const bookmark = heading.children.find(node => node.localName === "bookmark");
    assert.ok(bookmark, "Heading identifier must have an ODT bookmark destination");
    const name = bookmark.attributes.find(attr => attr.localName === "name")!.value;
    assert.equal(name, "destination");
    const link = blocks.find(node => node.localName === "p")!.children.find(node => node.localName === "a")!;
    assert.equal(link.attributes.find(attr => attr.localName === "href")!.value, "#" + name);
  } finally {await fs.destroy();}
});
