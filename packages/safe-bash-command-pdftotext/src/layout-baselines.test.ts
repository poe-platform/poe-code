import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, extractPdfToTextBytes } from "./index.js";

const cases: { name: string; bytes: Uint8Array; flags: string[]; expected: string }[] = [];
for (const size of [6, 16, 32]) for (const offset of [0.2, 0.325, 0.6]) {
  const doc = PdfDocument.create();
  const page = doc.addPage([1200, 1000]);
  for (let row = 0; row < 2; row++) {
    page.drawText(row ? "Second" : "First", { x: 50, y: 800 - row * size * 1.425, size });
    page.drawText(row ? "Right2" : "Right1", { x: 533, y: 800 - (row * 1.425 + offset) * size, size });
  }
  cases.push({ name: `font ${size}, offset ${offset}em`, bytes: doc.save(), flags: ["-layout"],
    expected: offset < 0.5 ? "First    Right1\nSecond   Right2\n\f" : "First\n         Right1\nSecond\n         Right2\n\f" });
}
const original = readFileSync(new URL("../../pdf-ast/src/fixtures/ibooks-layout-baselines.pdf", import.meta.url));
cases.push({ name: "original iBooks page has nine aligned prose pairs", bytes: original, flags: ["-f", "4", "-l", "4", "-layout"],
  expected: readFileSync(new URL("../../pdf-ast/src/fixtures/ibooks-layout-baselines.txt", import.meta.url), "utf8") });
for (const offset of [3.2, 5.2]) {
  const doc = PdfDocument.load(original);
  doc.getPage(3).setRawContentStream(`q 1 0 0 -1 50 708 cm
BT 16 0 0 -16 0 106.6922 Tm /TT2.0 1 Tf (tique nisl consectetur.) Tj ET
BT 16 0 0 -16 483 ${106.6922 + offset} Tm /TT2.0 1 Tf (Cras blandit elit) Tj ET
BT 16 0 0 -16 0 129.4922 Tm /TT2.0 1 Tf (enim at dolor) Tj ET
BT 16 0 0 -16 483 ${129.4922 + offset} Tm /TT2.0 1 Tf (tesque. Phasellus) Tj ET
Q`);
  cases.push({ name: `reduced original, offset ${offset}pt`, bytes: doc.save(), flags: ["-f", "4", "-l", "4", "-layout"],
    expected: "tique nisl consectetur.   Cras blandit elit\nenim at dolor             tesque. Phasellus\n\f" });
}
for (const { name, bytes, flags, expected } of cases) it(name, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.pdf", bytes);
  const args = createCommandArguments([...flags, "/input.pdf", "-"]);
  const chunks: Uint8Array[] = [];
  const result = await createPdftotextCommand().execute({
    command: "pdftotext", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } },
  });
  assert.equal(result.exitCode, 0);
  const output = Buffer.concat(chunks).toString();
  // Ignore unrelated absolute indentation of the original page footer.
  const normalize = (text: string) => text.split("\n").map(line => line.trimStart()).join("\n");
  if (bytes === original) assert.equal(normalize(output), normalize(expected));
  else assert.equal(output, expected);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  const direct = extractPdfToTextBytes(bytes, flags);
  assert.equal(direct.exitCode, 0);
  assert.equal(direct.stderr, "");
  assert.equal(direct.output, output);
});
