import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodePngImage } from "@poe-code/image-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { renderRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
// Original asymmetric drawing/PNG, stripped of unused Word styles and metadata.
const sample = new Uint8Array(await readFile(new URL("./fixtures/docx-rtf-image-flip-h.docx", import.meta.url)));
const parts = readZipArchiveEntries(sample), media = parts.get("word/media/image1.png")!;
// LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2) emits this
// picture property and reopens it as green/red above yellow/blue at 72x36pt.
const reflection = "{\\*\\picprop{\\sp{\\sn fFlipH}{\\sv 1}}}";

for (const route of ["command", "file"] as const) for (const flip of [' flipH="1"', ' flipH="0"', ""]) it(`retains inline PNG horizontal reflection ${flip || "absent"} (${route})`, async () => {
  const sourceParts = new Map(parts);
  sourceParts.set("word/document.xml", encode(decode(parts.get("word/document.xml")!).replace(' flipH="1"', flip)));
  const input = createStoredZipArchive(Object.fromEntries(sourceParts)), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.docx"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    const output = await readFuseFile(fs, "/output/input.rtf"), rtf = decode(output);
    const picture = rtf.indexOf("{\\pict\\pngblip\\picw80\\pich40\\picwgoal1440\\pichgoal720 ");
    assert.ok(picture > rtf.indexOf("Before") && rtf.indexOf("Before") >= 0 && picture < rtf.indexOf("After"));
    assert.equal(rtf.split("\\pict").length, 2);
    assert.equal(rtf.includes(reflection), flip === ' flipH="1"');
    const data = rtf.slice(rtf.indexOf(" ", picture) + 1).replace(reflection, "");
    const image = new Uint8Array(Buffer.from(data.slice(0, data.indexOf("}")), "hex"));
    assert.deepEqual(image, media, "retain the original encoded image bytes");
    const pixels = decodePngImage(image);
    assert.equal(pixels.width, 80); assert.equal(pixels.height, 40);
    const quadrants = [[20, 10], [60, 10], [20, 30], [60, 30]].map(([x, y]) => {
      const offset = (y! * pixels.width + x!) * 4;
      return [...pixels.data.slice(offset, offset + 3)];
    });
    assert.deepEqual(quadrants, [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]], "asymmetric source cannot hide a missing reflection");
    let text = "";
    for await (const chunk of renderRtf(toByteSource(output), {format: "text", signal: new AbortController().signal})) text += decode(chunk);
    assert.ok(text.includes("Before") && text.indexOf("After") > text.indexOf("Before"), text);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await fs.destroy();}
});

for (const failure of ["output budget", "cancel conversion", "cancel publication"]) it(`preserves source and destination on reflected PNG ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), cancelled = new Error("cancel reflection");
  const previous = encode("saved destination");
  try {
    await writeFuseFile(fs, "/input.docx", sample); await writeFuseFile(fs, "/input.rtf", previous);
    let diagnostic = "";
    const execution = runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {
      filesystem: {...fs, async publish(...values) {if (failure === "cancel publication") controller.abort(cancelled); return fs.publish!(...values);}},
      signal: controller.signal, limits: failure === "output budget" ? {maxOutputBytes: 400} : {},
      stdout: {async write() {if (failure === "cancel conversion") controller.abort(cancelled);}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}
    });
    if (failure === "output budget") {
      assert.equal((await execution).exitCode, 1);
      assert.ok(diagnostic.includes("outputBytes"), diagnostic);
    } else await assert.rejects(execution, error => error === cancelled);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), sample);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});
