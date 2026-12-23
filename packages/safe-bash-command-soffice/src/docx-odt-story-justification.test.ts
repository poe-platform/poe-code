import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";

const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}

// Original fixtures and recorded LibreOffice WASM 2.7.2 ODT expectations:
// word-story-alignment-parity.tar.xz, SHA256
// ff0144fc7d3fd60029138526aabcb08006da72b01f11e1f96733a022c90ee5fe.
// Both direct and inherited targets resolve to justify, single-word=false,
// and an unstretched final line. Reset remains left aligned.
for (const kind of ["header", "footer"] as const)
for (const mode of ["both", "inherited-both"])
it(`retains recorded ${kind} ${mode} justification without changing Reset or body styles`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-justification/story-alignment-${kind}-Courier-New-${mode}.docx`, import.meta.url)));
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
    assert.deepEqual(input, original);
    const archive = readZipArchiveEntries(await readFuseFile(fs, "/source.odt"));
    // Automatic style names are scoped to their XML part.
    const styles = [...elements(parseXml(new TextDecoder().decode(archive.get("styles.xml")), {retainContent: true}))];
    const content = [...elements(parseXml(new TextDecoder().decode(archive.get("content.xml")), {retainContent: true}))];
    const story = styles.find(node => node.localName === kind);
    assert.ok(story);
    const paragraphs = story.children.filter(node => node.localName === "p");
    assert.deepEqual(paragraphs.map(text), ["Alpha beta gamma delta epsilon zeta eta theta.", "Reset", "Alpha beta gamma delta epsilon zeta eta theta."]);
    for (const [index, paragraph] of paragraphs.entries()) {
      const style = styles.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"));
      assert.ok(style);
      const properties = style.children.find(node => node.localName === "paragraph-properties");
      assert.ok(properties);
      assert.equal(attr(properties, "text-align"), index === 1 ? "left" : "justify");
      assert.equal(attr(properties, "text-align-last"), undefined);
      assert.equal(attr(properties, "justify-single-word"), index === 1 ? undefined : "false");
      for (const property of ["margin-left", "margin-right", "text-indent", "margin-top", "margin-bottom"]) assert.equal(attr(properties, property), "0pt");
      assert.equal(attr(properties, "line-height"), "100%");
      for (const span of paragraph.children) {
        assert.equal(span.localName, "span");
        const spanStyle = styles.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"));
        assert.ok(spanStyle);
        const font = spanStyle.children.find(node => node.localName === "text-properties");
        assert.ok(font);
        assert.equal(attr(font, "font-size"), "12pt");
        assert.equal(attr(font, "font-family"), "Courier New");
        assert.equal(attr(font, "color"), "#3466a3");
      }
    }
    const body = content.filter(node => node.localName === "p");
    assert.deepEqual(body.map(text), ["Body before", "Body after"]);
    for (const paragraph of body) {
      const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"));
      assert.ok(style);
      assert.equal(attr(style.children.find(node => node.localName === "paragraph-properties")!, "text-align"), "left");
    }
  } finally {await fs.destroy();}
});
