import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { encodePng } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const red = encodePng({ width: 40, height: 40, data: Uint8Array.from({ length: 6400 }, (_, i) => i % 4 === 0 || i % 4 === 3 ? 255 : 0) });
const blue = encodePng({ width: 1, height: 1, data: Uint8Array.of(0, 0, 255, 255) });
function document(href = "Pictures/red.png", picture = red, anchor = "as-char", table = false) {
  const frame = (path: string) => `<draw:frame text:anchor-type="${anchor}" svg:width="36pt" svg:height="36pt"><draw:image xlink:href="${path}"/></draw:frame>`;
  const paragraph = `<text:p>Before ${frame(href)} between ${frame("Pictures/blue.png")} after</text:p>`;
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content xmlns:office="office" xmlns:text="text" xmlns:draw="draw" xmlns:svg="svg" xmlns:xlink="xlink" xmlns:table="table"><office:body><office:text>${table ? `<table:table><table:table-row><table:table-cell>${paragraph}</table:table-cell><table:table-cell><text:p>NEIGHBOR</text:p></table:table-cell></table:table-row></table:table>` : paragraph}</office:text></office:body></office:document-content>`),
    "Pictures/red.png": picture, "Pictures/blue.png": blue
  });
}
async function convert(input: Uint8Array, maxOutputBytes?: number, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/doc.odt", input); await writeFuseFile(fs, "/doc.rtf", previous);
  let stderr = "";
  const run = async () => createSofficeCommand({ limits: maxOutputBytes === undefined ? {} : { maxOutputBytes } }).execute({ command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/", "/doc.odt"]), signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  return { fs, previous, run, error: () => stderr };
}

for (const table of [false, true]) test(`ODT RTF retains two PNGs, dimensions, and surrounding text order (table=${table})`, async () => {
  const input = document(undefined, red, "as-char", table), { fs, run, error } = await convert(input);
  assert.equal((await run()).exitCode, 0, error());
  const rtf = new TextDecoder().decode(await readFuseFile(fs, "/doc.rtf"));
  const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
  const fragments = ["Before", "\\picw40\\pich40\\picwgoal720\\pichgoal720 " + hex(red), "between", "\\picw1\\pich1\\picwgoal720\\pichgoal720 " + hex(blue), "after"];
  let previous = -1;
  for (const fragment of fragments) { const at = rtf.indexOf(fragment); assert.ok(at > previous, fragment); previous = at; }
  if (table) {
    const cells = rtf.split("\\cell}");
    assert.equal(cells.length, 3);
    assert.ok(cells[0]!.includes("after"));
    assert.ok(cells[1]!.includes("NEIGHBOR"));
    assert.ok(!cells[1]!.includes("\\pict"));
  }
  assert.deepEqual(await readFuseFile(fs, "/doc.odt"), input);
});

for (const href of ["Pictures/missing.png", "../secret.png", "https://example.test/red.png"]) test(`ODT RTF rejects invalid image ${href} atomically`, async () => {
  const input = document(href), { fs, run, previous } = await convert(input);
  assert.equal((await run()).exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, "/doc.rtf"), previous);
  assert.deepEqual(await readFuseFile(fs, "/doc.odt"), input);
  assert.equal((await readFuseDirectory(fs, "/")).length, 2);
});

test("ODT RTF image output respects the output budget", async () => {
  const { fs, run, previous } = await convert(document(), 10);
  await assert.rejects(run);
  assert.deepEqual(await readFuseFile(fs, "/doc.rtf"), previous);
});


test("ODT RTF retains the reported 40x40 PNG fixture at 36pt", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/odt-rtf-images/input.odt", import.meta.url)));
  const { fs, run, error } = await convert(input);
  assert.equal((await run()).exitCode, 0, error());
  const source = readZipArchiveEntries(input);
  const picture = [...source].find(([name]) => name.startsWith("Pictures/"))![1];
  const rtf = new TextDecoder().decode(await readFuseFile(fs, "/doc.rtf"));
  assert.ok(rtf.includes(Buffer.from(picture).toString("hex")));
  assert.ok(rtf.includes("ROUNDTRIP marker"));
  assert.ok(rtf.includes("\\picw40\\pich40\\picwgoal720\\pichgoal720"));
  assert.deepEqual(await readFuseFile(fs, "/doc.odt"), input);
});

test("ODT RTF cancellation preserves the source and previous output", async () => {
  const controller = new AbortController();
  const { fs, run, previous } = await convert(document(), undefined, controller.signal);
  controller.abort(new Error("cancelled"));
  await assert.rejects(run);
  assert.deepEqual(await readFuseFile(fs, "/doc.rtf"), previous);
  assert.deepEqual(await readFuseFile(fs, "/doc.odt"), document());
});

for (const [name, input] of [["unsupported image format", document(undefined, encode("not a PNG"))], ["positioned image", document(undefined, red, "page")]] as const) test(`ODT RTF rejects ${name} atomically`, async () => {
  const { fs, run, previous } = await convert(input);
  assert.equal((await run()).exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, "/doc.rtf"), previous);
  assert.deepEqual(await readFuseFile(fs, "/doc.odt"), input);
  assert.equal((await readFuseDirectory(fs, "/")).length, 2);
});

for (const failure of ["output budget", "input budget", "cancellation", "invalid PNG", "missing image"]) test(`ODT RTF table image preserves source and prior output on ${failure}`, async () => {
  const input = document(failure === "missing image" ? "Pictures/missing.png" : undefined, failure === "invalid PNG" ? encode("invalid") : red, "as-char", true);
  const controller = new AbortController();
  const { fs, run, previous } = await convert(input, failure === "output budget" ? 600 : undefined, controller.signal);
  if (failure === "cancellation") controller.abort();
  if (failure === "input budget") {
    await assert.rejects(async () => createSofficeCommand({limits: {maxInputBytes: 10}}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "rtf", "/doc.odt"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}));
  } else if (failure === "output budget" || failure === "cancellation") await assert.rejects(run);
  else assert.equal((await run()).exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, "/doc.rtf"), previous);
  assert.deepEqual(await readFuseFile(fs, "/doc.odt"), input);
  assert.equal((await readFuseDirectory(fs, "/")).length, 2);
});

const jpegDocument = new Uint8Array(readFileSync(new URL("./fixtures/odt-rtf-jpeg.odt", import.meta.url)));
const jpeg = [...readZipArchiveEntries(jpegDocument)].find(([name]) => name.startsWith("Pictures/"))![1];

test("ODT RTF retains the original JPEG, authored dimensions and marker text", async () => {
  const { fs, run, error } = await convert(jpegDocument);
  assert.equal((await run()).exitCode, 0, error());
  const rtf = new TextDecoder().decode(await readFuseFile(fs, "/doc.rtf"));
  assert.ok(rtf.includes("\\jpegblip\\picw40\\pich40\\picwgoal720\\pichgoal720 " + Buffer.from(jpeg).toString("hex")));
  assert.ok(rtf.includes("HEADER preserved"));
  assert.ok(rtf.includes("ROUNDTRIP marker"));
  assert.deepEqual(await readFuseFile(fs, "/doc.odt"), jpegDocument);
});

for (const [name, bytes] of [
  ["truncated scan", jpeg.subarray(0, jpeg.length - 20)],
  ["missing end marker", jpeg.subarray(0, jpeg.length - 2)],
  ["invalid frame", Uint8Array.of(255, 216, 255, 217)]
] as const) test(`ODT RTF rejects JPEG ${name} atomically`, async () => {
  const input = document(undefined, bytes), { fs, run, previous } = await convert(input);
  assert.equal((await run()).exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, "/doc.rtf"), previous);
  assert.deepEqual(await readFuseFile(fs, "/doc.odt"), input);
  assert.equal((await readFuseDirectory(fs, "/")).length, 2);
});

for (const cancel of [false, true]) test(`ODT RTF streams a large JPEG with bounded reads (cancel=${cancel})`, async t => {
  // Large legal APP segments ensure the image cannot fit in one read window.
  const segment = new Uint8Array(60004);
  segment.set([255, 239, 234, 98]);
  const large = Buffer.concat([jpeg.subarray(0, 2), segment, segment, jpeg.subarray(2)]);
  const input = document(undefined, large), controller = new AbortController();
  const { fs, run, previous, error } = await convert(input, undefined, controller.signal);
  const read = PagedStorage.prototype.read;
  let largestRead = 0, cancelled = false;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length);
    const bytes = await read.call(this, position, length);
    if (cancel && bytes[0] === 255 && bytes[1] === 216) {
      cancelled = true; controller.abort(new Error("cancel JPEG"));
    }
    return bytes;
  });
  if (cancel) {
    await assert.rejects(run);
    assert.ok(cancelled);
    assert.deepEqual(await readFuseFile(fs, "/doc.rtf"), previous);
  } else {
    assert.equal((await run()).exitCode, 0, error());
    assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/doc.rtf")).includes(large.toString("hex")));
  }
  assert.ok(largestRead <= 65536, `largest read: ${largestRead}`);
  assert.deepEqual(await readFuseFile(fs, "/doc.odt"), input);
});
