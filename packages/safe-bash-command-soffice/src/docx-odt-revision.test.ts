import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
// Recorded from LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
const cases = {absent: null, empty: null, zero: "0", one: "1", seven: "7", fortytwo: "42", maximum: "32767"};
for (const mode of ["map", "file", "command"] as const) it(`preserves revision counts without changing body/styles (${mode})`, async () => {
  let baseline: Map<string, Uint8Array> | undefined;
  for (const [name, expected] of Object.entries(mode === "map" ? cases : {absent: null, empty: null, zero: "0"})) {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-revision/${name}.docx`, import.meta.url))), original = input.slice();
    const args = ["--headless", "--convert-to", "odt", "/source.docx"];
    let output: Uint8Array;
    if (mode === "map") {
      const files = new Map([["/source.docx", input]]);
      const result = await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(files.get("/source.docx"), original);
      output = files.get("/source.odt")!;
    } else {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/source.docx", input);
        let diagnostic = "";
        const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
        const result = mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
        assert.equal(result.exitCode, 0, diagnostic);
        output = await readFuseFile(fs, "/source.odt");
        assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
      } finally {await fs.destroy();}
    }
    const entries = readZipArchiveEntries(output);
    const metadata = entries.get("meta.xml");
    const properties = metadata ? parseXml(decode(metadata), {retainContent: true}).children.find(node => node.name === "office:meta")!.children : [];
    assert.deepEqual(properties.filter(node => node.name === "meta:editing-cycles").map(text), expected === null ? [] : [expected], name);
    if (expected !== null) assert.equal(attr(parseXml(decode(metadata)), "xmlns:meta"), "urn:oasis:names:tc:opendocument:xmlns:meta:1.0");
    const manifest = parseXml(decode(entries.get("META-INF/manifest.xml")));
    assert.equal(manifest.children.filter(node => attr(node, "manifest:full-path") === "meta.xml" && attr(node, "manifest:media-type") === "text/xml").length, metadata ? 1 : 0);
    assert.equal(text(parseXml(decode(entries.get("content.xml")), {retainContent: true}).children.find(node => node.name === "office:body")!), "Before Original Title After");
    if (baseline) for (const [path, bytes] of baseline) if (path !== "meta.xml" && path !== "META-INF/manifest.xml") assert.deepEqual(entries.get(path), bytes, `${name}: ${path}`);
    if (baseline?.has("meta.xml")) {
      const previous = parseXml(decode(baseline.get("meta.xml")), {retainContent: true}).children.find(node => node.name === "office:meta")!.children;
      assert.deepEqual(properties.filter(node => node.name !== "meta:editing-cycles"), previous);
    }
    baseline ??= entries;
  }
});
