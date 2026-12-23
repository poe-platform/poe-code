import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const gray = "<a:grayscl/>", mono = '<a:biLevel thresh="50000"/>';
const args = ["--headless", "--convert-to", "odt", "/source.docx"];

async function document(effects: string) {
  const entries = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-image-threshold/body.docx", import.meta.url))));
  const xml = decode(entries.get("word/document.xml"));
  assert.ok(xml.includes(mono));
  entries.set("word/document.xml", new TextEncoder().encode(xml.replace(mono, effects)));
  return createStoredZipArchive(Object.fromEntries(entries));
}

function inspect(output: Uint8Array, input: Uint8Array, mode: string) {
  const entries = readZipArchiveEntries(output), content = decode(entries.get("content.xml"));
  const nodes = [...elements(parseXml(content))], frames = nodes.filter(node => node.localName === "frame");
  assert.equal(frames.length, 1);
  const frame = frames[0]!;
  assert.equal(attr(frame, "width"), "48pt");
  assert.equal(attr(frame, "height"), "24pt");
  assert.equal(attr(frame, "anchor-type"), "as-char");
  const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
  const properties = style.children.find(node => node.localName === "graphic-properties")!;
  assert.equal(attr(properties, "color-mode") ?? "standard", mode);
  const image = frame.children.find(node => node.localName === "image")!;
  const original = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
  assert.deepEqual(entries.get(attr(image, "href")!), original, "preserve PNG bytes, including alpha");
  return [content, decode(entries.get("styles.xml"))].map(xml => xml.replaceAll(' draw:color-mode="greyscale"', "").replaceAll(' draw:color-mode="mono"', ""));
}

async function buffered(input: Uint8Array) {
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(files.get("/source.docx"), original);
  return files.get("/source.odt")!;
}

// Recorded with @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev
// 24.8.8.0.0: the final grayscl/biLevel child selects one editable color mode.
for (const [name, effects, mode] of [
  ["plain", "", "standard"],
  ["gray", gray, "greyscale"],
  ["mono", mono, "mono"],
  ["gray then mono", gray + mono, "mono"],
  ["mono then gray", mono + gray, "greyscale"],
  ["repeated gray", gray + gray, "greyscale"],
  ["repeated mono", mono + mono, "mono"],
  ["gray mono gray", gray + mono + gray, "greyscale"],
  ["mono gray mono", mono + gray + mono, "mono"],
  ["ignored effects", '<a:blur rad="12700"/><a:clrRepl><a:srgbClr val="FF0000"/></a:clrRepl><a:hsl hue="0" sat="50000" lum="50000"/><a:tint hue="0" amt="50000"/><a:fillOverlay blend="over"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:fillOverlay>', "standard"]
] as const) it(`retains the last DOCX body picture color effect in ODT (${name})`, async () => {
  const input = await document(effects), plain = await document("");
  assert.deepEqual(inspect(await buffered(input), input, mode), inspect(await buffered(plain), plain, "standard"),
    "surrounding text, geometry, styles and metadata remain unchanged");
});

for (const [command, effects, mode] of [
  [createSofficeCommand(), gray + mono, "mono"],
  [createLibreofficeCommand(), mono + gray, "greyscale"]
] as const) it(`retains the last picture color effect through ${command.name}`, async () => {
  const input = await document(effects), fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = await command.execute({
      command: command.name, cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    inspect(await readFuseFile(fs, "/source.odt"), input, mode);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});
