import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readCfb } from "@poe-code/spreadsheet-format-xls/biff-binary";
import { writeCfb } from "@poe-code/spreadsheet-format-xls/biff-write-binary";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeFileCli } from "./index.js";

const original = new Uint8Array(readFileSync(new URL("./fixtures/legacy-word/legacy-text.doc", import.meta.url)));
const encode = (text: string) => new TextEncoder().encode(text);
const context = { signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }, own() {} };
function modified(change: (word: DataView, table: Uint8Array, streams: Map<string, Uint8Array>) => void) {
  const streams = new Map(readCfb(original.slice(), context)), word = streams.get("WordDocument")!;
  change(new DataView(word.buffer, word.byteOffset, word.byteLength), streams.get("1Table")!, streams);
  return writeCfb(streams, context);
}
async function convert(input: Uint8Array, format: string, route: "command" | "file" | "bytes" = "command") {
  const fs = createMemoryFuseFileSystem(), previous = encode("KEEP"), output = `/input.${format}`;
  await writeFuseFile(fs, "/input.doc", input);
  await writeFuseFile(fs, output, previous);
  const args = ["--headless", "--convert-to", format, "/input.doc"];
  let stderr = "", stdout = "";
  const sinks = { stdout: {async write(bytes: Uint8Array) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}} };
  const files = new Map([["/input.doc", input], [output, previous]]);
  const result = route === "bytes" ? await runSofficeCli(args, files) : route === "file"
    ? await runSofficeFileCli(args, { filesystem: fs, ...sinks })
    : await createSofficeCommand().execute({command: "soffice", ...createCommandArguments(args), fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
  assert.deepEqual(route === "bytes" ? files.get("/input.doc") : await readFuseFile(fs, "/input.doc"), input);
  return {...result, stderr: "stderr" in result ? result.stderr : stderr, stdout: "stdout" in result ? result.stdout : stdout,
    output: route === "bytes" ? files.get(output)! : await readFuseFile(fs, output)};
}
for (const route of ["command", "file", "bytes"] as const) for (const format of ["txt", "pdf"]) {
  it(`imports the real Word97 paragraphs to ${format} through ${route}`, async () => {
    const result = await convert(original, format, route);
    assert.equal(result.exitCode, 0, result.stderr);
    if (format === "txt") assert.deepEqual(result.output, encode("\uFEFFFirst line\nSecond line\n"));
    else assert.equal(PdfDocument.load(result.output).extractText().trim(), "First line\nSecond line");
  });
}
it("maps mixed compressed and Unicode pieces in character order using the selected 0Table", async () => {
  const input = modified((word, table, streams) => {
    const body = streams.get("WordDocument")!;
    body.set(Uint8Array.of(0x43, 0x61, 0x66, 0xe9, 13), 2200);
    body.set(new Uint8Array(Buffer.from("世界\r\rEnd\r", "utf16le")), 2100);
    word.setUint32(76, 13, true);
    const start = word.getUint32(418, true);
    const clx = new DataView(table.buffer, table.byteOffset + start, 33);
    clx.setUint8(0, 2); clx.setUint32(1, 28, true);
    for (const [index, cp] of [0, 5, 13].entries()) clx.setUint32(5 + index * 4, cp, true);
    clx.setUint16(17, 0, true); clx.setUint32(19, 0x40000000 + 4400, true); clx.setUint16(23, 0, true);
    clx.setUint16(25, 0, true); clx.setUint32(27, 2100, true); clx.setUint16(31, 0, true);
    word.setUint32(422, 33, true); word.setUint16(10, word.getUint16(10, true) & ~0x200, true);
    streams.set("0Table", table); streams.set("1Table", new Uint8Array(4096));
  });
  const result = await convert(input, "txt");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, encode("\uFEFFCafé\n世界\n\nEnd\n"));
});
const invalid: Record<string, Parameters<typeof modified>[0]> = {
  "CLX outside table": word => word.setUint32(418, 0xffffff00, true),
  "truncated piece table": word => word.setUint32(422, 20, true),
  "piece outside document": (word, table) => new DataView(table.buffer, table.byteOffset).setUint32(word.getUint32(418, true) + 15, 0x3ffffff0, true),
  "body exceeds pieces": word => word.setUint32(76, 1000, true),
  "nonzero initial character": (word, table) => new DataView(table.buffer, table.byteOffset).setUint32(word.getUint32(418, true) + 5, 1, true),
  "missing selected table": (_word, _table, streams) => { streams.delete("1Table"); },
  "encrypted document": word => word.setUint16(10, word.getUint16(10, true) | 0x100, true),
  "unsupported version": word => word.setUint16(2, 0x65, true),
  "incomplete Unicode": (_word, _table, streams) => {
    const body = streams.get("WordDocument")!;
    new DataView(body.buffer, body.byteOffset).setUint16(2048, 0xd800, true);
  },
  "table cell control": (_word, _table, streams) => {streams.get("WordDocument")![2048] = 7;}
};
for (const [name, change] of Object.entries(invalid)) for (const format of ["txt", "pdf"]) {
  it(`rejects ${name} atomically for ${format}`, async () => {
    const result = await convert(modified(change), format);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.deepEqual(result.output, encode("KEEP"));
  });
}
for (const mode of ["input limit", "output limit", "cancel publication"] as const) it(`preserves source and destination on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(fs, "/input.doc", original); await writeFuseFile(fs, "/input.txt", encode("KEEP"));
  const operation = runSofficeFileCli(["--convert-to", "txt", "/input.doc"], {
    filesystem: mode === "cancel publication" ? {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}} : fs,
    signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: original.length - 1} : mode === "output limit" ? {maxOutputBytes: 10} : {},
    stdout: {async write() {}}, stderr: {async write() {}}
  });
  await assert.rejects(operation);
  assert.deepEqual(await readFuseFile(fs, "/input.doc"), original);
  assert.deepEqual(await readFuseFile(fs, "/input.txt"), encode("KEEP"));
});

it("decodes Unicode across bounded reads and excludes text after the main story", async () => {
  const text = "a".repeat(2047) + "😀" + "\r\rLast\r", suffix = "Hidden story\r";
  const input = modified((word, table, streams) => {
    const data = new Uint8Array(2048 + (text.length + suffix.length) * 2);
    data.set(streams.get("WordDocument")!.subarray(0, 2048));
    data.set(new Uint8Array(Buffer.from(text + suffix, "utf16le")), 2048);
    new DataView(data.buffer).setUint32(76, text.length, true);
    streams.set("WordDocument", data);
    new DataView(table.buffer, table.byteOffset).setUint32(word.getUint32(418, true) + 9, text.length + suffix.length, true);
  });
  const result = await convert(input, "txt");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, encode("\uFEFF" + text.split("\r").join("\n")));
});
it("skips bounded CLX property records before the piece table", async () => {
  const input = modified((word, table) => {
    const start = word.getUint32(418, true), clx = table.slice(start, start + 21);
    table.set(Uint8Array.of(1, 2, 0, 0, 0), start); table.set(clx, start + 5);
    word.setUint32(422, 26, true);
  });
  const result = await convert(input, "txt");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, encode("\uFEFFFirst line\nSecond line\n"));
});
for (const format of ["txt", "pdf"]) it(`does not create ${format} for truncated CFB input`, async () => {
  const fs = createMemoryFuseFileSystem(), bytes = original.slice(0, -1);
  await writeFuseFile(fs, "/input.doc", bytes);
  const result = await runSofficeFileCli(["--convert-to", format, "/input.doc"], {filesystem: fs,
    stdout: {async write() {assert.fail("No success output");}}, stderr: {async write() {}}});
  assert.equal(result.exitCode, 1);
  await assert.rejects(readFuseFile(fs, `/input.${format}`), {code: "ENOENT"});
  assert.deepEqual(await readFuseFile(fs, "/input.doc"), bytes);
});
it("cancels while parsing without publishing or retaining scratch files", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel Word parser");
  await writeFuseFile(fs, "/input.doc", original); await writeFuseFile(fs, "/input.txt", encode("KEEP"));
  const result = runSofficeFileCli(["--convert-to", "txt", "/input.doc"], {filesystem: fs, signal: controller.signal,
    inputBudget: {check() {setTimeout(() => controller.abort(failure), 0);}},
    stdout: {async write() {assert.fail("No success output");}}, stderr: {async write() {}}});
  await assert.rejects(result, error => error === failure);
  assert.deepEqual(await readFuseFile(fs, "/input.doc"), original);
  assert.deepEqual(await readFuseFile(fs, "/input.txt"), encode("KEEP"));
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.doc", "input.txt"]);
});
