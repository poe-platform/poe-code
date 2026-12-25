import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { encodePng } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const red = encodePng({ width: 40, height: 40, data: Uint8Array.from({ length: 6400 }, (_, i) => i % 4 === 0 || i % 4 === 3 ? 255 : 0) });
const blue = encodePng({ width: 1, height: 1, data: Uint8Array.of(0, 0, 255, 255) });
function document(href = "Pictures/red.png") {
  const frame = (path: string) => `<draw:frame text:anchor-type="as-char" svg:width="36pt" svg:height="36pt"><draw:image xlink:href="${path}"/></draw:frame>`;
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.text"),
    "META-INF/manifest.xml": encode('<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="Pictures/red.png" manifest:media-type="image/png"/><manifest:file-entry manifest:full-path="Pictures/blue.png" manifest:media-type="image/png"/></manifest:manifest>'),
    "content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"><office:body><office:text><text:p>Before ${frame(href)} between ${frame("Pictures/blue.png")} after</text:p></office:text></office:body></office:document-content>`),
    "Pictures/red.png": red, "Pictures/blue.png": blue
  });
}
async function convert(input: Uint8Array, maxOutputBytes?: number, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/doc.odt", input); await writeFuseFile(fs, "/doc.docx", previous);
  let stderr = "";
  const run = async () => createSofficeCommand({ limits: maxOutputBytes === undefined ? {} : { maxOutputBytes } }).execute({ command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/", "/doc.odt"]), signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  return { fs, previous, run, error: () => stderr };
}

test("ODT DOCX command retains two images, exact PNG bytes, dimensions, and surrounding text order", async () => {
  const input = document(), { fs, run, error } = await convert(input);
  assert.equal((await run()).exitCode, 0, error());
  const entries = readZipArchiveEntries(await readFuseFile(fs, "/doc.docx"));
  assert.deepEqual(entries.get("word/media/image1.png"), red);
  assert.deepEqual(entries.get("word/media/image2.png"), blue);
  const xml = new TextDecoder().decode(entries.get("word/document.xml"));
  const fragments = ["Before ", 'r:embed="image1"', " between ", 'r:embed="image2"', " after"];
  let previous = -1;
  for (const fragment of fragments) { const at = xml.indexOf(fragment); assert.ok(at > previous, `${fragment}: ${xml}`); previous = at; }
  assert.equal(xml.split('<wp:extent cx="457200" cy="457200"/>').length - 1, 2);
  const relationships = new TextDecoder().decode(entries.get("word/_rels/document.xml.rels"));
  for (const id of [1, 2]) assert.ok(relationships.includes(`Id="image${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${id}.png"`));
  assert.ok(new TextDecoder().decode(entries.get("[Content_Types].xml")).includes('ContentType="image/png"'));
  assert.deepEqual(await readFuseFile(fs, "/doc.odt"), input);
});

for (const href of ["Pictures/missing.png", "../secret.png", "https://example.test/red.png"]) test(`ODT DOCX rejects invalid image ${href} atomically`, async () => {
  const input = document(href), { fs, run, previous } = await convert(input);
  assert.equal((await run()).exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), previous);
  assert.deepEqual(await readFuseFile(fs, "/doc.odt"), input);
  assert.equal((await readFuseDirectory(fs, "/")).length, 2);
});

test("ODT DOCX image output respects the output budget", async () => {
  const { fs, run, previous } = await convert(document(), 10);
  await assert.rejects(run);
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), previous);
});


test("ODT DOCX retains the reported 40x40 PNG fixture at 36pt", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/odt-docx-images/input.odt", import.meta.url)));
  const { fs, run, error } = await convert(input);
  assert.equal((await run()).exitCode, 0, error());
  const source = readZipArchiveEntries(input), output = readZipArchiveEntries(await readFuseFile(fs, "/doc.docx"));
  const picture = [...source].find(([name]) => name.startsWith("Pictures/"))![1];
  assert.deepEqual(output.get("word/media/image1.png"), picture);
  const xml = new TextDecoder().decode(output.get("word/document.xml"));
  assert.ok(xml.includes("ROUNDTRIP marker"));
  assert.ok(xml.includes('<wp:extent cx="457200" cy="457200"/>'));
  assert.deepEqual(await readFuseFile(fs, "/doc.odt"), input);
});

test("ODT DOCX cancellation preserves the source and previous output", async () => {
  const controller = new AbortController();
  const { fs, run, previous } = await convert(document(), undefined, controller.signal);
  controller.abort(new Error("cancelled"));
  await assert.rejects(run);
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), previous);
  assert.deepEqual(await readFuseFile(fs, "/doc.odt"), document());
});
