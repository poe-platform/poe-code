import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}

function inspect(output: Uint8Array, input: Uint8Array, luminance: string | undefined) {
  const entries = readZipArchiveEntries(output), nodes = [...elements(parseXml(decode(entries.get("content.xml"))))];
  const frames = nodes.filter(node => node.localName === "frame");
  assert.equal(frames.length, 1);
  const frame = frames[0]!;
  assert.equal(attr(frame, "width"), "72pt");
  assert.equal(attr(frame, "height"), "36pt");
  assert.equal(attr(frame, "anchor-type"), "as-char");
  assert.equal(attr(frame, "transform"), undefined);
  const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
  const properties = style.children.find(node => node.localName === "graphic-properties")!;
  // Signed luminance recorded from LibreOffice WASM 2.7.2; PNG bytes stay intact.
  assert.equal(attr(properties, "luminance"), luminance);
  assert.equal(attr(properties, "contrast") ?? "0%", "0%");
  for (const side of ["left", "right", "top", "bottom"]) assert.equal(attr(properties, `margin-${side}`), "0pt");
  const image = frame.children.find(node => node.localName === "image")!;
  const original = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
  assert.deepEqual(entries.get(attr(image, "href")!), original);
}

for (const [name, luminance] of [["light", "20%"], ["dark", "-20%"], ["zero", undefined]] as const) it(`retains DOCX picture brightness in ODT (${name})`, async () => {
  const fixture = name === "zero" ? "docx-odt-image-margins/zero" : `docx-image-brightness/${name}`;
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.docx`, import.meta.url)));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  inspect(files.get("/source.odt")!, input, luminance);
});

it("retains negative brightness in a table through the public soffice command", async () => {
  const fs = createMemoryFuseFileSystem();
  const entries = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-image-brightness/dark.docx", import.meta.url))));
  const document = decode(entries.get("word/document.xml"))
    .replace("<w:body>", "<w:body><w:tbl><w:tr><w:tc>")
    .replace("<w:sectPr", "</w:tc></w:tr></w:tbl><w:sectPr");
  entries.set("word/document.xml", new TextEncoder().encode(document));
  const input = createStoredZipArchive(Object.fromEntries(entries));
  let stderr = "";
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "odt", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    inspect(await readFuseFile(fs, "/source.odt"), input, "-20%");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});
