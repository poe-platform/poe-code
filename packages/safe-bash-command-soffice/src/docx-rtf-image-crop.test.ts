import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { retainDocxRtf } from "./retained-docx-rtf.js";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
// Original document XML and media, with unused styles/metadata removed for speed.
// Crop/scale controls recorded from LibreOffice WASM 24.8.8.
const cases = [
  ["plain", 0, 0, 0, 0, 120, 120],
  ["crop-left", 300, 0, 0, 0, 160, 120],
  ["crop-right", 0, 300, 0, 0, 160, 120],
  ["crop-top", 0, 0, 150, 0, 120, 160],
  ["crop-bottom", 0, 0, 0, 150, 120, 160],
  ["crop-mixed", 120, 300, 60, 0, 184, 133],
  ["outset-left", -120, 0, 0, 0, 109, 120],
  ["outset-right", 0, -120, 0, 0, 109, 120],
  ["outset-top", 0, 0, -60, 0, 120, 109],
  ["outset-bottom", 0, 0, 0, -60, 120, 109]
] as const;

for (const [name, left, right, top, bottom, scaleX, scaleY] of cases)
for (const route of ["command", "file"] as const) it(`exports ${name} PNG crop at the authored size (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-image-transform-${name}.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "rtf", "/input.docx"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += decode(bytes); }};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
    : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0, diagnostic);
  const rtf = decode(await readFuseFile(fs, "/input.rtf"));
  const start = rtf.indexOf("{\\pict"), end = rtf.indexOf("}", start);
  assert.ok(start > rtf.indexOf("Before") && rtf.indexOf("Before") >= 0);
  assert.ok(end < rtf.indexOf("After"));
  const picture = rtf.slice(start, end), space = picture.indexOf(" ");
  const controls = new Map(picture.slice(1, space).split("\\").filter(Boolean).map(control => {
    const at = [...control].findIndex(char => char === "-" || char >= "0" && char <= "9");
    return at < 0 ? [control, 0] : [control.slice(0, at), Number(control.slice(at))];
  }));
  assert.equal(controls.get("picw"), 80); assert.equal(controls.get("pich"), 40);
  if (name === "plain") {
    assert.equal(controls.get("picwgoal"), 1440); assert.equal(controls.get("pichgoal"), 720);
  } else {
    for (const [control, expected] of Object.entries({picwgoal: 1200, pichgoal: 600, piccropl: left, piccropr: right, piccropt: top, piccropb: bottom, picscalex: scaleX, picscaley: scaleY}))
      assert.equal(controls.get(control), expected, control);
    // RTF crops the unscaled goal, then scales the remaining rectangle.
    assert.ok(Math.abs((1200 - left - right) * scaleX / 100 - 1440) < 10);
    assert.ok(Math.abs((600 - top - bottom) * scaleY / 100 - 720) < 10);
  }
  const media = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
  assert.deepEqual(new Uint8Array(Buffer.from(picture.slice(space + 1), "hex")), media);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
});

for (const attributes of ['l="-"', 'l="-1.5"', 'l="-2147483649"', 'l="-10000" r="110000"'])
it(`rejects malformed or empty crop before replacing RTF: ${attributes}`, async () => {
  const entries = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-image-transform-outset-left.docx", import.meta.url))));
  const xml = decode(entries.get("word/document.xml")!);
  assert.ok(xml.includes('l="-10000"'));
  entries.set("word/document.xml", new TextEncoder().encode(xml.replace('l="-10000"', attributes)));
  const input = createStoredZipArchive(Object.fromEntries(entries));
  const fs = createMemoryFuseFileSystem(), previous = new TextEncoder().encode("saved destination");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.rtf", previous);
  let diagnostic = "";
  const result = await runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {
    filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += decode(bytes); }}
  });
  assert.equal(result.exitCode, 1);
  assert.ok(diagnostic.includes("DOCX image crop"), diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
});

for (const name of ["crop-mixed", "outset-left"])
for (const failure of ["input budget", "output budget", "cancellation"] as const)
it(`preserves ${name} input and destination on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-image-transform-${name}.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel cropped RTF");
  const previous = new TextEncoder().encode("saved destination");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.rtf", previous);
  let diagnostic = "";
  const execution = runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {
    filesystem: fs, signal: controller.signal,
    limits: failure === "input budget" ? {maxInputBytes: input.length - 1} : failure === "output budget" ? {maxOutputBytes: 400} : {},
    stdout: {async write() { if (failure === "cancellation") controller.abort(reason); }},
    stderr: {async write(bytes) { diagnostic += decode(bytes); }}
  });
  if (failure === "input budget") await assert.rejects(execution, /Input byte limit/);
  else if (failure === "cancellation") await assert.rejects(execution, error => error === reason);
  else { assert.equal((await execution).exitCode, 1); assert.ok(diagnostic.includes("outputBytes"), diagnostic); }
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
});

for (const name of ["crop-mixed", "outset-left"])
for (const failure of [undefined, "write", "cancel"] as const)
it(`exports ${name} pictures through bounded caller storage (${failure ?? "eviction"})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-image-transform-${name}.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("crop backing failure");
  const context = {fs, cwd: "/", env: {}, signal: controller.signal};
  const storage = new PagedStorage(context, 1);
  const position = storage.allocate(input.length);
  await storage.write(position, input);
  let maximumRead = 0, maximumWrite = 0, outputStarted = false;
  const backing = new Proxy(storage, {get(target, key) {
    if (key === "read") return async (offset: number, length: number) => {
      maximumRead = Math.max(maximumRead, length); return target.read(offset, length);
    };
    if (key === "write") return async (offset: number, bytes: Uint8Array) => {
      maximumWrite = Math.max(maximumWrite, bytes.length);
      if (decode(bytes).includes(name === "crop-mixed" ? "\\piccropl120" : "\\piccropl-120")) {
        outputStarted = true;
        if (failure === "write") throw reason;
        if (failure === "cancel") controller.abort(reason);
      }
      return target.write(offset, bytes);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    const execution = retainDocxRtf(backing, {position, size: input.length}, context, 100000);
    if (failure) await assert.rejects(execution, error => error === reason);
    else assert.ok((await execution).size > 0);
    assert.ok(outputStarted);
    assert.ok(maximumRead <= 16384, String(maximumRead));
    assert.ok(maximumWrite <= 16384, String(maximumWrite));
    if (failure !== "cancel") assert.deepEqual(await storage.read(position, input.length), input);
  } finally { await storage.close(); }
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});
