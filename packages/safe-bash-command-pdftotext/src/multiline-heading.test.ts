import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, extractPdfToTextBytes, runPdftotextCli } from "./index.js";

it("keeps tagged LaTeX TOC entries joined across command and buffered APIs", async () => {
  const bytes = new Uint8Array(readFileSync(new URL("../../pdf-ast/src/fixtures/pdfjs-tagged-toc.pdf", import.meta.url)));
  const direct = extractPdfToTextBytes(bytes, []);
  assert.equal(direct.exitCode, 0);
  assert.ok(direct.output.includes("2.1 Mathematics . . . . . . . . . . . . ."));
  assert.ok(direct.output.includes("Theorems . . . . . . . . . . . . . . ."));
  const asyncResult = await runPdftotextCli(["/input.pdf", "-"], new Map([["/input.pdf", bytes]]));
  assert.equal(asyncResult.exitCode, 0);
  assert.equal(asyncResult.output, direct.output);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.pdf", bytes);
  const args = createCommandArguments(["/input.pdf", "-"]);
  const chunks: Uint8Array[] = [];
  const result = await createPdftotextCommand().execute({
    command: "pdftotext", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(Buffer.concat(chunks).toString(), direct.output);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});

for (const authors of [false, true]) it(`reads a multiline title before lower columns (authors=${authors})`, async () => {
  const doc = PdfDocument.create();
  const page = doc.addPage([612, 792]);
  const heading = ["RESEARCH ARTICLE", "Title first", "Title second", "Title third"];
  page.drawText(heading[0]!, { x: 200, y: 690, size: 8 });
  for (let row = 0; row < 3; row++) page.drawText(heading[row + 1]!, { x: 200, y: 668 - row * 22.5, size: 18 });
  if (authors) {
    heading.push("First author", "Second author");
    page.drawText("First author", { x: 200, y: 599, size: 9 });
    page.drawText("Second author", { x: 200, y: 587, size: 9 });
  }
  const columnTop = authors ? 560 : 400;
  for (let row = 0; row < 2; row++) {
    page.drawText(`Sidebar ${row + 1}`, { x: 36, y: columnTop - row * 12, size: 9 });
    page.drawText(`Body ${row + 1}`, { x: 200, y: columnTop - row * 12, size: 9 });
  }
  const bytes = doc.save();
  const direct = extractPdfToTextBytes(bytes, []);
  assert.equal(direct.exitCode, 0);
  assert.deepEqual(direct.output.trim().split("\n").filter(Boolean), [
    ...heading, "Sidebar 1", "Sidebar 2", "Body 1", "Body 2",
  ]);
  const asyncResult = await runPdftotextCli(["/input.pdf", "-"], new Map([["/input.pdf", bytes]]));
  assert.equal(asyncResult.exitCode, 0);
  assert.equal(asyncResult.output, direct.output);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.pdf", bytes);
  const args = createCommandArguments(["/input.pdf", "-"]);
  const chunks: Uint8Array[] = [];
  const result = await createPdftotextCommand().execute({
    command: "pdftotext", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(Buffer.concat(chunks).toString(), direct.output);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
