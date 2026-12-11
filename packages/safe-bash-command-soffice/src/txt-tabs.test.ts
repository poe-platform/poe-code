import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

for (const route of ["command", "file", "sync", "async"] as const) {
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.txt", input);
  let stderr = "";
  const files = new Map([["/input.txt", input.slice()]]);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.txt"];
  const stdout = { async write() {} }, diagnostic = { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } };
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
    : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr: diagnostic})
    : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout, stderr: diagnostic
  });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.deepEqual(files.get("/input.txt"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.txt"), input);
  const output = route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf");
  await fs.destroy();
  return PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
}

it(`places short and long TXT prefixes at the same LibreOffice WASM tab stop (${route})`, async () => {
  const origins: number[] = [];
  // Reference PDFs: @matbee/libreoffice-converter 2.7.2, LibreOffice WASM 24.8.8.
  // Compare the offset from the text origin; font and margin parity are separate.
  for (const name of ["txt-tab-short", "txt-literal-tabs"]) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/txt-tabs/${name}.txt`, import.meta.url)));
    const reference = PdfDocument.load(new Uint8Array(await readFile(new URL(`./fixtures/txt-tabs/${name}.pdf`, import.meta.url)))).getPage(0).evaluateDisplayList().glyphs;
    const actual = await convert(input);
    assert.equal(actual.map(g => g.unicode).join(""), new TextDecoder().decode(input).trim().split("\t").join(""));
    const beta = actual.find(g => g.unicode === "B")!;
    const expected = reference.find(g => g.unicode === "B")!.matrix[4] - reference[0]!.matrix[4];
    assert.ok(Math.abs(beta.matrix[4] - actual[0]!.matrix[4] - expected) < 0.01);
    assert.equal(beta.baselineY, actual[0]!.baselineY);
    origins.push(beta.matrix[4]);
  }
  assert.equal(origins[0], origins[1]);
});

for (const [line, content, stop] of [
  ["\tBeta", "Beta", 1],
  ["\t\tBeta", "Beta", 2],
  ["A\t\tBeta", "ABeta", 2],
  ["MMMMMM\tBeta", "MMMMMMBeta", 2],
  ["é\tBeta東京 café", "éBeta東京 café", 1]
] as const) it(`preserves TXT tab positioning and content: ${JSON.stringify(line)} (${route})`, async () => {
  const glyphs = await convert(new TextEncoder().encode("Origin\n" + line));
  const actual = glyphs.slice("Origin".length);
  assert.equal(actual.map(g => g.unicode).join(""), content);
  const beta = actual.find(g => g.unicode === "B")!;
  assert.equal(actual[0]!.fontName, glyphs[0]!.fontName);
  assert.ok(Math.abs(beta.matrix[4] - glyphs[0]!.matrix[4] - stop * 35.45) < 0.01);
  assert.equal(beta.baselineY, actual[0]!.baselineY);
});
}
