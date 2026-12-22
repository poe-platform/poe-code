import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";
import recorded from "./fixtures/odt-docx-footer-geometry/recorded.json" with {type: "json"};

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}

// Recorded WASM DOCX margins recover the saved-reference body pagination.
// The same footer remains anchored at its original distance from the page edge.
for (const row of recorded.cases) it(`reserves the recorded DOCX footer extent: ${row.file}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-footer-geometry/${row.file}`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    const margins = nodes.find(node => node.localName === "pgMar")!;
    const attribute = (name: string) => Number(margins.attributes.find(attr => attr.localName === name)!.value);
    assert.deepEqual([attribute("top"), attribute("left"), attribute("right"), attribute("footer")], [1080, 1080, 1080, 1080]);
    assert.deepEqual(nodes.filter(node => node.localName === "t").map(node => node.text), Array.from({length: 36}, (_, index) => `Body line ${String(index + 1).padStart(2, "0")}`));
    const hasFooter = row.footerOrigins.length > 0;
    assert.equal(parts.has("word/footer1.xml"), hasFooter);
    assert.equal(nodes.filter(node => node.localName === "footerReference").length, Number(hasFooter));
    if (hasFooter) {
      const footer = [...elements(parseXml(new TextDecoder().decode(parts.get("word/footer1.xml"))))];
      assert.deepEqual(footer.filter(node => node.localName === "t").map(node => node.text), ["Footer marker"]);
      for (const node of footer.filter(node => node.localName === "rFonts"))
        assert.equal(node.attributes.find(attr => attr.localName === "ascii")?.value, row.font);
      for (const node of footer.filter(node => node.localName === "sz"))
        assert.equal(node.attributes.find(attr => attr.localName === "val")?.value, "36");
    }
    assert.equal(attribute("bottom"), row.bottom, `body lines per page: ${row.bodyLines.join(", ")}`);

  } finally {await fs.destroy();}
});
