import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {decodePng, PdfDocument} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {return node.localName === "s" ? " " : node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");}

const baselines = new Map<string, {matrix: unknown; glyphs: unknown}>();

for (const story of ["header", "footer"]) for (const mode of ["plain", "combined-light", "combined-dark"])
it(`bakes combined ${story} picture tone ${mode} through the public ODT command`, async () => {
  const backing = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-combined-tone/${story}-${mode}.docx`, import.meta.url)));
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
    // LibreOffice WASM 2.7.2 bakes MSO combined tone and resets both properties.
    assert.equal(attr(properties, "contrast") ?? "0%", "0%");
    assert.equal(attr(properties, "luminance") ?? "0%", "0%");
    for (const [name, value] of Object.entries({"margin-left": "0pt", "margin-right": "0pt", "margin-top": "0pt", "margin-bottom": "0pt", "vertical-pos": "top", "vertical-rel": "baseline"})) assert.equal(attr(properties, name), value, name);
    const image = frame.children.find(node => node.localName === "image")!;
    const original = readZipArchiveEntries(input).get("word/media/image1.png")!;
    const retained = entries.get(attr(image, "href")!)!;
    if (mode === "plain") assert.deepEqual(retained, original);
    const pixels = decodePng(retained);
    assert.equal(pixels.width, 80); assert.equal(pixels.height, 40);
    assert.equal(pixels.data.filter((value, index) => index % 4 === 3 && value === 0).length, 800);
    const originalPixels = decodePng(original);
    // Eight opaque color bars recorded from the reference ODT images. Check every
    // visible pixel and the original alpha mask, including the transparent band.
    const samples = mode === "combined-light"
      ? [[70,97,124],[97,124,152],[124,152,179],[152,179,206],[179,206,233],[206,97,70],[152,152,152],[43,255,43]]
      : mode === "combined-dark"
        ? [[0,25,63],[25,63,100],[63,100,138],[100,138,175],[138,175,213],[175,25,0],[100,100,100],[0,249,0]]
        : [[32,64,96],[64,96,128],[96,128,160],[128,160,192],[160,192,224],[192,64,32],[128,128,128],[0,255,0]];
    for (let offset = 0; offset < pixels.data.length; offset += 4) {
      assert.equal(pixels.data[offset + 3], originalPixels.data[offset + 3], `alpha ${offset / 4}`);
      if (pixels.data[offset + 3]) assert.deepEqual([...pixels.data.subarray(offset, offset + 3)], samples[Math.floor(offset / 4 % 80 / 10)], `pixel ${offset / 4}`);
    }
    assert.equal(content.filter(node => node.localName === "frame").length, 0);
    assert.deepEqual(content.filter(node => node.localName === "p").map(text), ["Page 1", "Page 2"]);
    assert.ok(content.some(node => attr(node, "break-before") === "page"));
    assert.equal(styles.filter(node => node.localName === "master-page").length, 1);
    // Reopen the exported ODT through the public command. Both pages must keep
    // the adjusted image exactly once, with the same frame and story text.
    const reread = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"}}', "--outdir", "/reread", "/output/source.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}
    });
    assert.equal(reread.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const pdf = PdfDocument.load(await readFuseFile(backing, "/reread/source.pdf"));
    assert.equal(pdf.pageCount, 2);
    for (let page = 0; page < pdf.pageCount; page++) {
      const display = pdf.getPage(page).evaluateDisplayList();
      assert.equal(display.images.length, 1);
      const image = display.images[0]!;
      assert.equal(image.width, 80); assert.equal(image.height, 40);
      assert.deepEqual(image.decodedRgba, pixels.data);
      const geometry = {matrix: image.matrix, glyphs: display.glyphs};
      const key = `${story}-${page}`;
      if (mode === "plain") baselines.set(key, geometry);
      else assert.deepEqual(geometry, baselines.get(key), "picture and text geometry remain unchanged");
      assert.ok(pdf.getPage(page).extractText().includes(`Page ${page + 1}`));
    }
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/output")).map(entry => decode(entry.name)).sort(), ["source.odt"]);
  } finally {await backing.destroy();}
});
