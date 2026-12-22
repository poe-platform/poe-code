import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";
import reference from "./fixtures/odt-docx-picture-rotation/reference.json" with {type: "json"};

function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attributes = (node: XmlElement) => Object.fromEntries(node.attributes.map(attribute => [attribute.localName, attribute.value]));
for (const expected of reference.cases) it(`retains editable ${expected.name} picture rotation and occupied DOCX geometry`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-picture-rotation/${expected.name}.odt`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/source.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/source.odt"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), input);
    const output = readZipArchiveEntries(await readFuseFile(fs, "/source.docx"));
    const nodes = [...elements(parseXml(new TextDecoder().decode(output.get("word/document.xml")), {retainContent: true}))];
    for (const name of ["inline", "extent", "effectExtent", "xfrm", "ext"] as const) {
      const found = nodes.filter(node => node.localName === name);
      if (name === "effectExtent" && !found.length && Object.values(expected[name]).every(value => value === "0")) continue;
      assert.equal(found.length, 1, name);
      const actual = attributes(found[0]!);
      if (name === "inline") for (const key of Object.keys(actual)) if (!key.startsWith("dist")) delete actual[key];
      assert.deepEqual(actual, expected[name], name);
    }
    const originalImages = [...readZipArchiveEntries(input)].filter(([path]) => path.startsWith("Pictures/"));
    const images = [...output].filter(([path]) => path.startsWith("word/media/"));
    assert.equal(images.length, 1);
    assert.equal(originalImages.length, 1);
    assert.deepEqual(images[0]![1], originalImages[0]![1], "keep original encoded pixels");
    const texts = nodes.filter(node => node.localName === "t").flatMap(node => node.content.filter(part => part.kind === "text").map(part => part.text)).join("");
    assert.equal(texts, "Alpha  GammaBody marker");
    const order = nodes.filter(node => node.localName === "t" || node.localName === "drawing").map(node => node.localName === "drawing" ? "[picture]" : node.content.filter(part => part.kind === "text").map(part => part.text).join("")).join("");
    assert.equal(order, "Alpha [picture] GammaBody marker");
  } finally {await fs.destroy();}
});
