import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { decodePngImage } from "@poe-code/image-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { renderRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, runSofficeFileCli, createStoredZipArchive, readZipArchiveEntries } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
// Original drawing and PNG, with unused Word styles and metadata removed.
const sample = new Uint8Array(await readFile(new URL("./fixtures/docx-rtf-inline-image.docx", import.meta.url)));
const sourceParts = readZipArchiveEntries(sample);
const media = [...sourceParts].find(([name]) => name.startsWith("word/media/"))!;

for (const route of ["command", "file"] as const) it(`retains the inline PNG between editable paragraphs (${route})`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", sample);
  const args = ["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.docx"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += decode(bytes); }};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
    : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0, diagnostic);
  const output = await readFuseFile(fs, "/output/input.rtf"), rtf = decode(output);
  assert.equal(rtf.split("\\pict").length, 2);
  const start = rtf.indexOf("{\\pict\\pngblip\\picw40\\pich40\\picwgoal720\\pichgoal720 ");
  assert.ok(start > rtf.indexOf("Before") && rtf.indexOf("Before") >= 0);
  assert.ok(start < rtf.indexOf("After"));
  const image = new Uint8Array(Buffer.from(rtf.slice(rtf.indexOf(" ", start) + 1, rtf.indexOf("}", start)), "hex"));
  assert.deepEqual(image, media[1]);
  const pixels = decodePngImage(image);
  assert.equal(pixels.width, 40); assert.equal(pixels.height, 40);
  assert.deepEqual(pixels.data, Uint8Array.from({length: 40 * 40 * 4}, (_, i) => i % 4 === 0 || i % 4 === 3 ? 255 : 0));
  let text = "";
  for await (const chunk of renderRtf(toByteSource(output), {format: "text", signal: new AbortController().signal})) text += decode(chunk);
  assert.ok(text.indexOf("Before") >= 0 && text.indexOf("After") > text.indexOf("Before"), text);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), sample);
});

for (const failure of ["output budget", "input budget", "cancellation", "invalid PNG", "missing image"]) it(`preserves source and destination on inline PNG ${failure}`, async () => {
  const parts = new Map(sourceParts);
  if (failure === "invalid PNG") parts.set(media[0], encode("invalid PNG"));
  if (failure === "missing image") parts.delete(media[0]);
  const input = createStoredZipArchive(Object.fromEntries(parts)), previous = encode("saved destination");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), cancelled = new Error("cancelled");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.rtf", previous);
  let diagnostic = "";
  const execution = runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {
    filesystem: fs, signal: controller.signal,
    limits: failure === "input budget" ? {maxInputBytes: input.length - 1} : failure === "output budget" ? {maxOutputBytes: 400} : {},
    stdout: {async write() { if (failure === "cancellation") controller.abort(cancelled); }},
    stderr: {async write(bytes) { diagnostic += decode(bytes); }}
  });
  if (failure === "input budget") await assert.rejects(execution, /Input byte limit/);
  else if (failure === "cancellation") await assert.rejects(execution, error => error === cancelled);
  else {
    assert.equal((await execution).exitCode, 1);
    assert.ok(diagnostic.includes(failure === "output budget" ? "outputBytes" : failure === "invalid PNG" ? "PNG" : "Missing referenced DOCX image"), diagnostic);
  }
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
});

for (const [name, before, after] of [
  ["crop", "<a:blip r:embed=\"rId9\"/>", '<a:blip r:embed="rId9"/><a:srcRect l="25000"/>'],
  ["rotation", "<a:xfrm>", '<a:xfrm rot="5400000">'],
  ["horizontal reflection", "<a:xfrm>", '<a:xfrm flipH="1">'],
  ["vertical reflection", "<a:xfrm>", '<a:xfrm flipV="1">']
]) it(`keeps unsupported ${name} explicit without replacing output`, async () => {
  const parts = new Map(sourceParts), xml = decode(parts.get("word/document.xml")!);
  assert.ok(xml.includes(before!));
  parts.set("word/document.xml", encode(xml.replace(before!, after!)));
  const input = createStoredZipArchive(Object.fromEntries(parts)), previous = encode("saved destination");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.rtf", previous);
  let diagnostic = "";
  const result = await runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {
    filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += decode(bytes); }}
  });
  assert.equal(result.exitCode, 1);
  assert.ok(diagnostic.includes("positioned or transformed image"), diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
});
