import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";

for (const mode of ["sync", "async", "command"] as const) {
  async function convert(body: string, controls = "") {
    const source = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0\fswiss Arial;}}\paperw12240\paperh15840\margl1440\margr1440\margt1440\margb1440\f0\fs24 ${controls}\pard ${body}}`);
    const files = new Map([["/input.rtf", source]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.rtf", source);
    const args = ["--headless", "--convert-to", "pdf", "/input.rtf"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/input.rtf") : files.get("/input.rtf"), source);
    const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    return Array.from({length: pdf.pageCount}, (_, index) => {
      const lines: {text: string; y: number}[] = [];
      for (const glyph of pdf.getPage(index).evaluateDisplayList().glyphs) {
        if (lines.at(-1)?.y !== glyph.baselineY) lines.push({text: "", y: glyph.baselineY});
        lines.at(-1)!.text += glyph.unicode;
      }
      return lines;
    });
  }
  // Both renderers cover every gap; the async adapter retains group scope.
  for (const [name, body, offsets] of [
    ["plain", String.raw`Alpha\par Beta\par`, [0, 13.8]],
    ["after18", String.raw`\sa360 Alpha\par\pard Beta\par`, [0, 31.8]],
    ["before18", String.raw`Alpha\par\pard\sb360 Beta\par`, [0, 31.8]],
    ["consecutive and reset", String.raw`\sa360 Alpha\par Beta\par\pard Gamma\par Delta`, [0, 31.8, 63.6, 77.4]],
    ["explicit zero", String.raw`\sa360 Alpha\sa0\par\sb0 Beta`, [0, 13.8]],
    ["group scope", String.raw`{\sa360 Alpha\par}Beta\par Gamma`, [0, 31.8, 45.6]],
    ["overlapping gaps", String.raw`\sa360 Alpha\par\pard\sb240 Beta`, [0, 31.8]],
    ["line within paragraph", String.raw`\sa360 Alpha\line Beta\par\pard Gamma`, [0, 13.8, 45.6]],
    ["plain keeps paragraph style", String.raw`\sa360 Alpha\plain\par Beta`, [0, 31.8]],
    ["hidden controls", String.raw`Alpha{\*\unknown\sa720}\par Beta`, [0, 13.8]]
  ] as const) if (mode !== "async" || name === "group scope") it(`honors RTF paragraph spacing: ${name} (${mode})`, async () => {
    const pages = await convert(body);
    assert.equal(pages.length, 1);
    assert.equal(pages[0]!.length, offsets.length);
    for (const [index, offset] of offsets.entries()) assert.ok(Math.abs(pages[0]![index]!.y - (708.75 - offset)) < 0.001, JSON.stringify(pages));
  });
  if (mode !== "async") it(`moves a spaced paragraph to the next page without carrying the gap (${mode})`, async () => {
    const pages = await convert(String.raw`\sa360 Alpha\par\pard Beta`, String.raw`\paperh2000\margt200\margb200\sa0`);
    assert.equal(pages.length, 1);
    const overflow = await convert(String.raw`\sa1200 Alpha\par\pard Beta`, String.raw`\paperh2000\margt200\margb200`);
    assert.equal(overflow.length, 2);
    assert.equal(overflow[0]![0]!.text, "Alpha");
    assert.equal(overflow[1]![0]!.text, "Beta");
    assert.equal(overflow[0]![0]!.y, overflow[1]![0]!.y);
  });
}

for (const failure of ["output limit", "cancellation", "invalid spacing"] as const) it(`preserves spaced RTF source and existing output on ${failure}`, async () => {
  const input = new TextEncoder().encode(failure === "invalid spacing" ? String.raw`{\rtf1\sa9007199254740992 Alpha\par Beta}` : String.raw`{\rtf1\sa360 Alpha\par Beta}`);
  const previous = Uint8Array.of(1, 2, 3), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
  if (failure === "cancellation") controller.abort();
  const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  const execute = async () => command.execute({command: command.name, cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  });
  if (failure === "invalid spacing") assert.notEqual((await execute()).exitCode, 0);
  else await assert.rejects(execute, failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});
