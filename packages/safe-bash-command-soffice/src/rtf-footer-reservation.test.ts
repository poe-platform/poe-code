import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";

// Recorded LibreOffice WASM 24.8.8.0.0, converter 2.7.2 (wrapper b72a3d5,
// self-reported LibreOffice d1c9e0e4). Baselines are distances from the page top.
const fixtures: {name: string; input: string; pages: {text: string; baseline: number}[][]}[] = JSON.parse(
  await readFile(new URL("./fixtures/rtf-footer-reservation.json", import.meta.url), "utf8"));

for (const route of ["command", "file"] as const) for (const fixture of fixtures)
it(`matches recorded footer reservation: ${fixture.name} (${route})`, async () => {
  const input = new TextEncoder().encode(fixture.input), original = input.slice();
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.rtf"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, fixture.pages.length);
    for (const [page, expected] of fixture.pages.entries()) {
      const lines = new Map<number, string>();
      for (const glyph of pdf.getPage(page).evaluateDisplayList().glyphs)
        lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
      const actual = [...lines].map(([y, text]) => ({text, baseline: 240 - y}));
      assert.deepEqual(actual.map(line => line.text), expected.map(line => line.text));
      for (const [index, line] of actual.entries()) {
        // Preserve existing tenth-point footer anchoring; body positions are exact.
        const tolerance = line.text.startsWith("Line") ? 0.002 : 0.051;
        assert.ok(Math.abs(line.baseline - expected[index]!.baseline) < tolerance,
          `${line.text}: ${line.baseline} != ${expected[index]!.baseline}`);
      }
      const body = actual.filter(line => line.text.startsWith("Line"));
      const footer = actual.filter(line => !line.text.startsWith("Line"));
      if (footer.length) assert.ok(body.at(-1)!.baseline < footer[0]!.baseline);
    }
  } finally { await fs.destroy(); }
});

for (const bodySize of [12, 18]) for (const footerSize of [12, 24])
for (const distance of [18, 36]) for (const footerLines of [0, 1, 3])
it(`keeps nonbinding footers below body text (${bodySize}, ${footerSize}, ${distance}, ${footerLines})`, async () => {
  const footer = footerLines ? String.raw`{\footer\pard\f0\fs${footerSize * 2} ` + Array(footerLines).fill("Footer").join(String.raw`\line `) + String.raw`\par}` : "";
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}}\dntblnsbdb\paperw8640\paperh4800\margl720\margr720\margt720\margb720\footery${distance * 20} ${footer}\pard\f0\fs${bodySize * 2} Body\par}`);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.rtf"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "Footer".repeat(footerLines) + "Body");
    const body = glyphs.slice(-4);
    assert.ok(body.every(g => Math.abs(240 - g.baselineY - (bodySize === 12 ? 47.25 : 52.9)) < 0.002));
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  } finally { await fs.destroy(); }
});

for (const failure of ["no body space", "input limit", "output limit", "cancellation"] as const)
it(`preserves footer source and existing PDF on ${failure}`, async () => {
  const fixture = fixtures.at(-1)!;
  const input = new TextEncoder().encode(failure === "no body space" ? fixture.input.replace(String.raw`\footery720`, String.raw`\footery4000`) : fixture.input);
  const previous = new TextEncoder().encode("previous PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel footer pagination");
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    let diagnostic = "";
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    const operation = command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    if (failure === "no body space") {
      assert.equal((await operation).exitCode, 1);
      assert.ok(diagnostic.includes("no usable body area"), diagnostic);
    } else await assert.rejects(async () => operation, failure === "cancellation" ? reason : {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
  } finally { await fs.destroy(); }
});
