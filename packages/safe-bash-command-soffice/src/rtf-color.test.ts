import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
for (const mode of ["command", "async", "sync"] as const) {
  async function convert(input: Uint8Array) {
    const previous = encode("existing output"), files = new Map([["/doc.rtf", input], ["/doc.pdf", previous]]);
    const fs = createMemoryFuseFileSystem();
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.rtf"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    const output = mode === "command" ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!;
    assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/doc.rtf") : files.get("/doc.rtf"), input);
    if (result.exitCode) assert.deepEqual(output, previous);
    return {exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr, output};
  }


  it(`resolves scoped RTF colors and automatic black (${mode})`, async () => {
    const result = await convert(encode(String.raw`{\rtf1{\colortbl;\red255\green0\blue0;\red0\green255\blue0;\red0\green0\blue255;}Before {\cf1 Red{\cf2\b Green{\cf3\i Blue}Green}Red\cf0 Auto\cf1 Red\plain Plain} After}`));
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(result.output).getPage(0).evaluateDisplayList().glyphs;
    const runs = [
      ["Before ", [0, 0, 0], "LiberationSerif"], ["Red", [255, 0, 0], "LiberationSerif"],
      ["Green", [0, 255, 0], "LiberationSerif-Bold"], ["Blue", [0, 0, 255], "LiberationSerif-BoldItalic"],
      ["Green", [0, 255, 0], "LiberationSerif-Bold"], ["Red", [255, 0, 0], "LiberationSerif"],
      ["Auto", [0, 0, 0], "LiberationSerif"], ["Red", [255, 0, 0], "LiberationSerif"],
      ["Plain After", [0, 0, 0], "LiberationSerif"]
    ] as const;
    assert.deepEqual(glyphs.map(g => [g.unicode, [g.color.r, g.color.g, g.color.b].map(c => Math.round(c * 255)), g.fontName]),
      runs.flatMap(([text, color, font]) => [...text].map(char => [char, color, font])));
  });
  it(`preserves mixed RTF color channels (${mode})`, async () => {
    const result = await convert(encode(String.raw`{\rtf1{\colortbl;\red12\green34\blue56;}\cf1 Mixed}`));
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(result.output).getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(g => [g.unicode, [g.color.r, g.color.g, g.color.b].map(c => Math.round(c * 255))]),
      [..."Mixed"].map(char => [char, [12, 34, 56]]));
  });
  for (const control of ["cf", "cf-1", "cf2", "cf999999999999999999999999", "red256", "green-1"]) {
    it(`rejects malformed RTF color ${control} atomically (${mode})`, async () => {
      const source = control.startsWith("cf") ? `{\\rtf1{\\colortbl;\\red255;}Before\\${control} Bad}`
        : `{\\rtf1{\\colortbl;\\${control};}Bad}`;
      const result = await convert(encode(source));
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /RTF color/);
    });
  }
}

for (const failure of ["output limit", "cancellation"] as const) it(`keeps colored RTF source and existing PDF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(String.raw`{\rtf1{\colortbl;\red255;}Before{\cf1 Red}After}`), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
  const controller = new AbortController();
  if (failure === "cancellation") controller.abort();
  const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  await assert.rejects(async () => command.execute({ command: command.name, cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});
