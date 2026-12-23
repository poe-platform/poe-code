import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {decodePng} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {return node.localName === "s" ? " " : node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");}

for (const story of ["header", "footer"]) for (const mode of ["plain", "light", "dark"])
it(`retains editable ${story} picture brightness ${mode} through the public ODT command`, async () => {
  const backing = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-brightness/${story}-${mode}.docx`, import.meta.url)));
  let stderr = "";
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input);
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const entries = readZipArchiveEntries(await readFuseFile(backing, "/output/source.odt"));
    const styles = [...elements(parseXml(decode(entries.get("styles.xml")), {retainContent: true}))];
    const content = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
    const storyNode = styles.find(node => node.localName === story)!;
    assert.ok(storyNode);
    assert.equal(text(storyNode), `${story === "header" ? "Header" : "Footer"} textAfter`);
    const frames = [...elements(storyNode)].filter(node => node.localName === "frame");
    assert.equal(frames.length, 1);
    const frame = frames[0]!;
    assert.equal(attr(frame, "width"), "48pt");
    assert.equal(attr(frame, "height"), "24pt");
    assert.equal(attr(frame, "anchor-type"), "as-char");
    assert.equal(attr(frame, "name"), "Picture 1");
    const style = styles.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
    assert.equal(attr(style, "parent-style-name"), "Graphics");
    const properties = style.children.find(node => node.localName === "graphic-properties")!;
    // Recorded LibreOffice WASM 2.7.2: preserve signed whole-percent brightness and the RGBA PNG.
    assert.equal(attr(properties, "luminance"), mode === "light" ? "20%" : mode === "dark" ? "-20%" : undefined);
    assert.equal(attr(properties, "contrast") ?? "0%", "0%");
    for (const [name, value] of Object.entries({"margin-left": "0pt", "margin-right": "0pt", "margin-top": "0pt", "margin-bottom": "0pt", "vertical-pos": "top", "vertical-rel": "baseline"})) assert.equal(attr(properties, name), value, name);
    const image = frame.children.find(node => node.localName === "image")!;
    const original = readZipArchiveEntries(input).get("word/media/image1.png")!;
    const retained = entries.get(attr(image, "href")!)!;
    assert.deepEqual(retained, original);
    const pixels = decodePng(retained);
    assert.equal(pixels.width, 80); assert.equal(pixels.height, 40);
    assert.equal(pixels.data.filter((value, index) => index % 4 === 3 && value === 0).length, 800);
    assert.equal(content.filter(node => node.localName === "frame").length, 0);
    assert.deepEqual(content.filter(node => node.localName === "p").map(text), ["Page 1", "Page 2"]);
    assert.ok(content.some(node => attr(node, "break-before") === "page"));
    assert.equal(styles.filter(node => node.localName === "master-page").length, 1);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/output")).map(entry => decode(entry.name)).sort(), ["source.odt"]);
  } finally {await backing.destroy();}
});

it("rejects invalid story brightness without replacing the destination or source", async () => {
  const fs = createMemoryFuseFileSystem();
  const entries = readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/docx-story-brightness/footer-light.docx", import.meta.url))));
  entries.set("word/audit-footer.xml", new TextEncoder().encode(decode(entries.get("word/audit-footer.xml")).replace('bright="20000"', 'bright="100001"')));
  const input = createStoredZipArchive(Object.fromEntries(entries));
  const previous = new TextEncoder().encode("previous ODT");
  let stderr = "";
  try {
    await writeFuseFile(fs, "/source.docx", input);
    await writeFuseFile(fs, "/source.odt", previous);
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}
    });
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes("Invalid DOCX picture brightness"), stderr);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), previous);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
