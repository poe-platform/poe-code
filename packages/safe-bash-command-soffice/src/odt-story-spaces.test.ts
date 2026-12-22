import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createQuotaFuseFileSystem } from "@poe-code/safe-fs/fs/quota";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-story-spaces.json" with {type: "json"};

const inputs = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/odt-story-spaces.zip", import.meta.url))));
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(attr => attr.localName === name)?.value;

for (const format of ["docx", "rtf"]) for (const sample of recorded.cases)
  it(`retains recorded WASM counted spaces: ${sample.name} to ${format}`, async () => {
    const source = inputs.get(sample.name + ".odt")!;
    assert.equal(createHash("sha256").update(source).digest("hex"), sample.inputSha256);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", source);
      let diagnostic = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "/input.odt"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", `input.${format}`].sort());
      const output = await readFuseFile(fs, `/input.${format}`);
      if (format === "docx") {
        const parts = readZipArchiveEntries(output);
        const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get(`word/${sample.story}1.xml`))))];
        const text = nodes.filter(node => node.localName === "t");
        assert.equal(text.map(node => node.text).join(""), sample.text);
        assert.ok(text.every(node => attribute(node, "space") === "preserve"));
        for (const run of nodes.filter(node => node.localName === "r")) {
          const properties = run.children.find(node => node.localName === "rPr");
          assert.equal(attribute(properties?.children.find(node => node.localName === "rFonts"), "ascii"), sample.family);
          assert.equal(Number(attribute(properties?.children.find(node => node.localName === "sz"), "val")) / 2, sample.size);
          assert.equal(attribute(properties?.children.find(node => node.localName === "color"), "val"), sample.color);
        }
        const body = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
        assert.deepEqual(body.filter(node => node.localName === "p").map(p => [...elements(p)].filter(node => node.localName === "t").map(node => node.text).join("")), ["Body marker", "Next paragraph"]);
      } else {
        let depth = 0, storyDepth = 0, text = "", body = "", size = 0, font = 0, color = 0;
        for await (const token of tokenizeRtf(toByteSource(output), {signal: new AbortController().signal})) {
          if (token.kind === "open") depth++;
          if (token.kind === "control" && token.name === sample.story) storyDepth = depth;
          if (storyDepth) {
            if (token.kind === "control") {
              if (token.name === "fs") size = token.parameter!;
              if (token.name === "f") font = token.parameter!;
              if (token.name === "cf") color = token.parameter!;
            }
            if (token.kind === "byte") {
              text += String.fromCharCode(token.byte);
              assert.equal(size / 2, sample.size);
              assert.equal(["Arial", "Times New Roman", "Courier New"][font], sample.family);
              assert.equal(color, 1);
            }
          } else if (token.kind === "byte") body += String.fromCharCode(token.byte);
          if (token.kind === "close") {if (depth === storyDepth) storyDepth = 0; depth--;}
        }
        assert.equal(depth, 0);
        assert.equal(text, sample.text);
        assert.ok(body.endsWith("Body markerNext paragraph"));
        assert.ok(new TextDecoder().decode(output).includes("\\red52\\green102\\blue163;"));
      }
    } finally {await fs.destroy();}
  });

const document = (count: string) => createStoredZipArchive({
  "content.xml": new TextEncoder().encode('<office:document-content><office:body><office:text><text:p>Body</text:p></office:text></office:body></office:document-content>'),
  "styles.xml": new TextEncoder().encode(`<office:document-styles><office:master-styles><style:master-page style:name="Standard"><style:header><text:p>Alpha<text:s text:c="${count}"/>Beta</text:p></style:header></style:master-page></office:master-styles></office:document-styles>`)
});

for (const format of ["docx", "rtf"]) it(`retains a story-space count across storage chunks in ${format} (file API)`, async () => {
  const fs = createMemoryFuseFileSystem(), source = document("32769");
  try {
    await writeFuseFile(fs, "/input.odt", source);
    const result = await runSofficeFileCli(["--convert-to", format, "/input.odt"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    const output = await readFuseFile(fs, `/input.${format}`), expected = "Alpha" + " ".repeat(32769) + "Beta";
    if (format === "docx") {
      const nodes = [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("word/header1.xml"))))];
      assert.equal(nodes.filter(node => node.localName === "t").map(node => node.text).join(""), expected);
    } else assert.ok(new TextDecoder().decode(output).includes(expected));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
  } finally {await fs.destroy();}
});

for (const format of ["docx", "rtf"]) for (const failure of ["quota", "cancel", "output", "0", "-1", "1.5", "NaN", "9007199254740992", "1".repeat(33)])
  it(`preserves files and cleans storage on story-space ${format} ${failure}`, async t => {
    const fs = createQuotaFuseFileSystem(createMemoryFuseFileSystem(), {maxBytes: 2 * 1024 * 1024});
    const source = document(failure === "quota" || failure === "cancel" ? "1000000000" : failure === "output" ? "3" : failure);
    const previous = new TextEncoder().encode("previous output"), controller = new AbortController();
    let chunks = 0;
    const write = PagedStorage.prototype.write;
    t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
      assert.ok(bytes.length <= 16384);
      if (bytes.length === 16384 && bytes.every(byte => byte === 32)) {
        chunks++;
        if (failure === "cancel") controller.abort(new Error("stop story spaces"));
      }
      return write.call(this, position, bytes);
    });
    try {
      await writeFuseFile(fs, "/input.odt", source); await writeFuseFile(fs, `/input.${format}`, previous);
      let diagnostic = "";
      const operation = createSofficeCommand({limits: failure === "output" ? {maxOutputBytes: 10} : {}}).execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", format, "/input.odt"]),
        signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
      });
      if (failure === "cancel" || failure === "output") await assert.rejects(async () => operation, {message: failure === "cancel" ? "stop story spaces" : "Output byte limit exceeded"});
      else {
        assert.equal((await operation).exitCode, 1);
        assert.match(diagnostic, failure === "quota" ? /quota|ENOSPC/i : /Invalid ODT space count/);
      }
      if (failure === "quota" || failure === "cancel") assert.ok(chunks > 0);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
      assert.deepEqual(await readFuseFile(fs, `/input.${format}`), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", `input.${format}`].sort());
    } finally {await fs.destroy();}
  });
