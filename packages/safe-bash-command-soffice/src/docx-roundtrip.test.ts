import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { it } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { PdfDocument, extractDocumentImages } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const input = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-roundtrip/${name}.docx`, import.meta.url)));
const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.docx"];
const saved = encode("existing destination");
const attribute = (element: XmlElement, name: string) => element.attributes.find(value => value.localName === name)?.value;

function* elements(root: XmlElement): Generator<XmlElement> {
  yield root;
  for (const child of root.children) yield* elements(child);
}

function inspect(bytes: Uint8Array, table: boolean) {
  const parts = readZipArchiveEntries(bytes);
  const xml = (name: string) => {
    assert.ok(parts.has(name), `missing ${name}`);
    return parseXml(new TextDecoder().decode(parts.get(name)));
  };
  const document = [...elements(xml("word/document.xml"))];
  assert.ok(document.some(node => node.localName === "t" && node.text === (table ? "BESIDE IMAGE" : "ROUNDTRIP marker")));
  assert.equal(document.some(node => node.localName === "tbl"), table);
  const relationships = xml("word/_rels/document.xml.rels").children;
  const picture = document.find(node => node.localName === "blip");
  assert.ok(picture, "drawing must survive the round trip");
  const image = relationships.find(node => attribute(node, "Id") === attribute(picture, "embed"));
  assert.ok(image);
  assert.ok(parts.get(posix.resolve("/word", attribute(image, "Target")!).slice(1))!.length > 0);
  if (!table) {
    const reference = document.find(node => node.localName === "headerReference");
    assert.ok(reference, "header reference must survive the round trip");
    const header = relationships.find(node => attribute(node, "Id") === attribute(reference, "id"));
    assert.ok(header);
    assert.ok([...elements(xml(posix.resolve("/word", attribute(header, "Target")!).slice(1)))].some(node => node.localName === "t" && node.text === "HEADER preserved"));
  }
  const types = xml("[Content_Types].xml").children;
  for (const name of parts.keys()) {
    assert.ok(types.some(node => attribute(node, "PartName") === "/" + name || attribute(node, "Extension") === name.split(".").at(-1)), `content type for ${name}`);
    if (!name.endsWith(".rels")) continue;
    const base = name === "_rels/.rels" ? "/" : "/" + name.slice(0, name.lastIndexOf("/_rels/"));
    for (const relationship of xml(name).children) {
      if (attribute(relationship, "TargetMode") === "External") continue;
      const target = posix.resolve(base, attribute(relationship, "Target")!).slice(1);
      assert.ok(parts.has(target), `${name} must resolve ${target}`);
    }
  }
  return parts;
}

for (const name of ["docx-roundtrip", "table-picture"]) for (const mode of ["sync", "async", "file", "command"] as const) {
  it(`preserves the complete ${name} package (${mode})`, async () => {
    const source = input(name), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", source);
    const files = new Map([["/input.docx", source]]);
    let diagnostic = "";
    const sinks = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); } } };
    const result = mode === "sync" ? runSofficeCliSync(args, files)
      : mode === "async" ? await runSofficeCli(args, files)
      : mode === "file" ? await runSofficeFileCli(args, { filesystem: fs, ...sinks })
      : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    const output = mode === "sync" || mode === "async" ? files.get("/output/input.docx")! : await readFuseFile(fs, "/output/input.docx");
    assert.deepEqual(inspect(output, name === "table-picture"), inspect(source, name === "table-picture"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(files.get("/input.docx"), source);
  });
}

for (const name of ["docx-roundtrip", "table-picture"]) it(`exports round-tripped ${name} content to PDF`, async () => {
  const files = new Map([["/input.docx", input(name)]]);
  assert.equal((await runSofficeCli(args, files)).exitCode, 0);
  const result = await runSofficeCli(["--convert-to", "pdf", "/output/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  for (const text of name === "docx-roundtrip" ? ["ROUNDTRIP marker", "HEADER preserved"] : ["Image table", "BESIDE IMAGE"])
    assert.ok(pdf.extractText().includes(text));
  assert.equal(extractDocumentImages(pdf.cos).length, 1);
});

for (const problem of ["truncated", "missing-document", "corrupt-media", "xml", "limit", "cancel", "publication", "authority"]) {
  it(`preserves source and destination on DOCX round-trip ${problem}`, async () => {
    const source = input("docx-roundtrip");
    let bytes: Uint8Array = source;
    if (problem === "truncated") bytes = source.slice(0, -10);
    if (problem === "missing-document") bytes = createStoredZipArchive({ "word/header1.xml": encode("<w:hdr/>") });
    if (problem === "xml") bytes = createStoredZipArchive({ "word/document.xml": encode('<w:document attr="unterminated') });
    if (problem === "corrupt-media") {
      bytes = createStoredZipArchive({ "word/document.xml": encode("<w:document/>"), "word/media/image.png": encode("media payload") });
      const offset = new TextDecoder().decode(bytes).indexOf("media payload");
      assert.ok(offset >= 0);
      bytes[offset] = bytes[offset]! ^ 1;
    }
    const backing = createMemoryFuseFileSystem(), controller = new AbortController();
    await writeFuseFile(backing, "/input.docx", bytes);
    await mkdirFusePath(backing, "/output");
    await writeFuseFile(backing, "/output/input.docx", saved);
    const fs = problem === "publication" ? { ...backing,
      async publish(...params: Parameters<NonNullable<typeof backing.publish>>) {
        return backing.publish!(params[0], params[1], (async function* () {
          for await (const chunk of params[2]) { yield chunk; throw new Error("publication interrupted"); }
        })(), params[3]);
      }
    } : backing;
    if (problem === "authority") delete fs.publish;
    const conversion = runSofficeFileCli(args, { filesystem: fs, signal: controller.signal,
      ...(problem === "limit" ? { limits: { maxOutputBytes: bytes.length - 1 } } : {}),
      stdout: { async write() { if (problem === "cancel") controller.abort(); } }, stderr: { async write() {} }
    });
    if (["limit", "cancel", "publication", "authority"].includes(problem)) await assert.rejects(conversion);
    else assert.equal((await conversion).exitCode, 1);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), bytes);
    assert.deepEqual(await readFuseFile(backing, "/output/input.docx"), saved);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "output"]);
    assert.deepEqual((await readFuseDirectory(backing, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.docx"]);
  });
}
