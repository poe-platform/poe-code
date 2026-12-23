import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {return node.localName === "s" ? " " : node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");}

// Two-page DOCX inputs with unused styles removed. Mode recorded from LibreOffice
// WASM 2.7.2 / LibreOfficeDev 24.8.8.0.0; grayscale retains the source RGBA PNG.
for (const kind of ["header", "footer"]) it(`retains editable ${kind} grayscale without changing pixels, frames or text`, async () => {
  const outputs = [];
  for (const mode of ["plain", "gray"]) {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-grayscale/${kind}-${mode}.docx`, import.meta.url)));
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      await writeFuseFile(fs, "/source.docx", input);
      const result = await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.docx"]),
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const entries = readZipArchiveEntries(await readFuseFile(fs, "/output/source.odt"));
      const styles = [...elements(parseXml(decode(entries.get("styles.xml")), {retainContent: true}))];
      const content = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
      const story = styles.find(node => node.localName === kind)!;
      assert.equal(text(story), `${kind === "header" ? "Header" : "Footer"} textAfter`);
      const frames = [...elements(story)].filter(node => node.localName === "frame");
      assert.equal(frames.length, 1);
      assert.equal(content.filter(node => node.localName === "frame").length, 0);
      const frame = frames[0]!;
      assert.equal(attr(frame, "width"), "48pt");
      assert.equal(attr(frame, "height"), "24pt");
      assert.equal(attr(frame, "anchor-type"), "as-char");
      assert.equal(attr(frame, "transform"), undefined);
      const style = styles.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
      const properties = style.children.find(node => node.localName === "graphic-properties")!;
      assert.equal(attr(properties, "color-mode") ?? "standard", mode === "gray" ? "greyscale" : "standard");
      const image = frame.children.find(node => node.localName === "image")!;
      const original = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
      assert.deepEqual(entries.get(attr(image, "href")!), original);
      assert.deepEqual(content.filter(node => node.localName === "p").map(text), ["Page 1", "Page 2"]);
      assert.ok(content.some(node => attr(node, "break-before") === "page"));
      assert.equal(styles.filter(node => node.localName === "master-page").length, 1);
      for (const path of ["styles.xml", "content.xml"])
        entries.set(path, new TextEncoder().encode(decode(entries.get(path)).replace(' draw:color-mode="greyscale"', "")));
      outputs.push(entries);
      assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["source.odt"]);
    } finally {await fs.destroy();}
  }
  assert.deepEqual(outputs[1], outputs[0]);
});
