import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PdfDocument, cosDict, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, extractPdfToTextBytes, runPdftotextCli } from "./index.js";

const original = readFileSync(new URL("../../pdf-ast/src/fixtures/pdfbox-acroforms-rotation.pdf", import.meta.url));
const raw = readFileSync(new URL("./fixtures/acroforms-rotation-raw.txt", import.meta.url), "utf8");
for (const control of ["original", "clean", "unrotated"]) {
  const document = PdfDocument.load(original), page = document.getPage(1);
  if (control === "clean") dictSet(page.pageDict, "Resources", cosDict());
  if (control === "unrotated") page.setRotation(0);
  const input = control === "original" ? original : document.save();
  for (const mode of ["logical", "raw"]) test(`keeps rotated form paragraphs contiguous (${control}, ${mode})`, async () => {
    const flags = mode === "raw" ? ["-raw"] : ["-f", "2", "-l", "2"];
    const direct = extractPdfToTextBytes(input, flags);
    assert.equal(direct.exitCode, 0, direct.stderr);
    const args = createCommandArguments([...flags, "/input.pdf", "-"]);
    const buffered = await runPdftotextCli(args.args, new Map([["/input.pdf", input]]));
    assert.equal(buffered.exitCode, 0, buffered.stderr);
    assert.equal(buffered.output, direct.output);
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
    const chunks: Uint8Array[] = [];
    const result = await createPdftotextCommand().execute({
      command: "pdftotext", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(chunks).toString(), direct.output);
    if (mode === "raw") assert.equal(direct.output, raw);
    else {
      const lines = direct.output.split("\n").map(line => line.trim()).filter(Boolean);
      for (const rotation of [0, 90, 180, 270]) {
        const narrow = rotation === 0 || rotation === 180;
        const expected = narrow ? ["acrobat.page90.multi.rotatio", `n${rotation}`, "Lorem ipsum dolor sit amet,", "consetetur sadipscing elitr,", "sed diam nonumy eirmod", "tempor invidunt ut labore et", "dolore magna aliquyam erat,", "sed diam voluptua."]
          : [`acrobat.page90.multi.rotation${rotation}`, "Lorem ipsum dolor sit amet, consetetur", "sadipscing elitr, sed diam nonumy", "eirmod tempor invidunt ut labore et", "dolore magna aliquyam erat, sed diam", "voluptua."];
        const start = narrow ? lines.findIndex((line, i) => line === expected[0] && lines[i + 1] === expected[1]) : lines.indexOf(expected[0]!);
        assert.ok(start >= 0, direct.output);
        assert.deepEqual(lines.slice(start, start + expected.length), expected);
      }
    }
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
