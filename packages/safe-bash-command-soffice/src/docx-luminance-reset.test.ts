import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {decodePngImage} from "@poe-code/image-ast";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-luminance-reset/reference.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}

function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}

async function input(effects: string) {
  const entries = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-luminance-reset/source.docx", import.meta.url))));
  entries.set("word/document.xml", new TextEncoder().encode(decode(entries.get("word/document.xml")).replace('<a:lum bright="20000"/>', effects)));
  return createStoredZipArchive(Object.fromEntries(entries));
}

for (const expected of reference.cases) it(`replaces both DOCX luminance values with the final element (${expected.name})`, async () => {
  const source = await input(expected.effects), original = source.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", source);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = await readFuseFile(fs, "/source.odt"), entries = readZipArchiveEntries(output);
    const nodes = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
    const frames = nodes.filter(node => node.localName === "frame");
    assert.equal(frames.length, 1);
    const frame = frames[0]!;
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
    const properties = style.children.find(node => node.localName === "graphic-properties")!;
    assert.equal(attr(properties, "luminance") ?? "0%", expected.luminance);
    assert.equal(attr(properties, "contrast") ?? "0%", expected.contrast);
    assert.equal(attr(frame, "width"), "48pt");
    assert.equal(attr(frame, "height"), "24pt");
    assert.equal(attr(frame, "anchor-type"), "as-char");
    assert.equal(attr(frame, "transform"), undefined);
    const image = frame.children.find(node => node.localName === "image")!;
    const bitmap = entries.get(attr(image, "href")!)!;
    const pixels = decodePngImage(bitmap);
    assert.deepEqual([pixels.width, pixels.height], [80, 40]);
    assert.equal(createHash("sha256").update(pixels.data).digest("hex"), expected.rgbaSha256);
    const sourceEntries = readZipArchiveEntries(source), sourceImage = sourceEntries.get("word/media/image1.png")!;
    assert.deepEqual(pixels.data.filter((_, i) => i % 4 === 3), decodePngImage(sourceImage).data.filter((_, i) => i % 4 === 3));
    if (!expected.name.startsWith("both") || ["both-empty", "both-zero-bright", "both-zero-contrast", "both-zero-both"].includes(expected.name))
      assert.deepEqual(bitmap, sourceImage);
    const content = nodes.filter(node => node.localName === "p").map(text).join("");
    const sourceNodes = [...elements(parseXml(decode(sourceEntries.get("word/document.xml"))))];
    assert.equal(content, sourceNodes.filter(node => node.localName === "t").map(node => node.text).join(""));
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);

    if (["bright-contrast", "contrast-bright", "both-empty"].includes(expected.name)) {
      // Corrected ODTs recorded as full-page pixel/text exact in LibreOffice WASM.
      // Compare their rereads with our export through the same renderer.
      const recorded = new Uint8Array(await readFile(new URL(`./fixtures/docx-luminance-reset/${expected.name}.odt`, import.meta.url)));
      const files = new Map([["/actual.odt", output], ["/expected.odt", recorded]]);
      const result = await runSofficeCli(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"}}', "/actual.odt", "/expected.odt"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      const actual = PdfDocument.load(files.get("/actual.pdf")!), control = PdfDocument.load(files.get("/expected.pdf")!);
      assert.equal(actual.pageCount, 2);
      assert.equal(actual.pageCount, control.pageCount);
      for (let page = 0; page < actual.pageCount; page++) {
        assert.deepEqual(actual.getPage(page).evaluateDisplayList().glyphs, control.getPage(page).evaluateDisplayList().glyphs);
        assert.deepEqual(actual.getPage(page).renderToBitmap({scale: 1}), control.getPage(page).renderToBitmap({scale: 1}));
      }
    }
  } finally {await fs.destroy();}
});

for (const route of ["map", "file"] as const) for (const valid of [true, false])
it(`keeps luminance resets and validation through the ${route} SDK (${valid ? "valid" : "invalid"})`, async () => {
  const source = await input(`<a:lum bright="${valid ? "20000" : "100001"}" contrast="30000"/><a:lum/>`);
  const previous = new TextEncoder().encode("previous output"), files = new Map([["/source.docx", source], ["/source.odt", previous]]);
  const args = ["--convert-to", "odt", "/source.docx"];
  let output: Uint8Array, exitCode: number, stderr = "";
  if (route === "map") {
    const result = await runSofficeCli(args, files);
    exitCode = result.exitCode; stderr = result.stderr; output = files.get("/source.odt")!;
    assert.deepEqual(files.get("/source.docx"), source);
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
      const result = await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}});
      exitCode = result.exitCode; output = await readFuseFile(fs, "/source.odt");
      assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
    } finally {await fs.destroy();}
  }
  assert.equal(exitCode, valid ? 0 : 1, stderr);
  if (!valid) {
    assert.ok(stderr.includes("Invalid DOCX picture brightness"));
    assert.deepEqual(output, previous);
  } else {
    const parts = readZipArchiveEntries(output);
    assert.deepEqual([...parts].find(([name]) => name.startsWith("Pictures/"))![1], readZipArchiveEntries(source).get("word/media/image1.png"));
  }
});

for (const mode of ["input limit", "output limit", "cancel"] as const)
it(`preserves source and previous output when luminance export hits ${mode}`, async () => {
  const source = await input('<a:lum bright="20000" contrast="30000"/><a:lum/>');
  const previous = new TextEncoder().encode("previous output"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), failure = new Error(mode);
  try {
    await writeFuseFile(fs, "/source.docx", source);
    await writeFuseFile(fs, "/source.odt", previous);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
        controller.abort(failure); return target.publish!(...args);
      };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    await assert.rejects(runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
