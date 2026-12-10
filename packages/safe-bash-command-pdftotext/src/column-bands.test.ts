import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, extractPdfToTextBytes } from "./index.js";

function extract(name: string) {
  const bytes = readFileSync(new URL(`../../pdf-ast/src/fixtures/${name}.pdf`, import.meta.url));
  const result = extractPdfToTextBytes(bytes, []);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  return result.output;
}

it("reads the PDFBox poem's paired stanzas in order", () => {
  const output = extract("pdfbox-poems-beads-cropbox");
  const blocks = output.split("\n\n").filter(Boolean).map(block => block.split("\n")[0]);
  assert.deepEqual(blocks.slice(0, 9), [
    "Wer reitet so spät durch Nacht und Wind?",
    "Mein Sohn, was birgst du so bang dein Gesicht?",
    "„Du liebes Kind, komm, geh mit mir!",
    "Mein Vater, mein Vater, und hörest du nicht,",
    "„Willst, feiner Knabe, du mit mir gehn?",
    "Mein Vater, mein Vater, und siehst du nicht dort",
    "ARGAN, seul dans sa chambre, assis, une table devant lui, compte des parties d'apothicaire avec",
    "„Ich liebe dich, mich reizt deine schöne Gestalt;",
    "Dem Vater grauset’s; er reitet geschwind,",
  ]);
  assert.ok(output.includes("Er fasst ihn sicher, er hält ihn warm.\n\nMein Sohn, was birgst du so bang dein Gesicht?"));
  assert.ok(output.includes("\f\"Plus, du vingt-sixième, un clystère carminatif"));
  assert.ok(output.includes("mon Dieu! Ils me laisseront ici mourir. Drelin, drelin, drelin."));
});

it("preserves the PDF.js asymmetric report's prose and sidebar", () => {
  const output = extract("pdfjs-chrome-text-selection-markedContent");
  assert.ok(output.startsWith([
    "We reiterate our EUR 8.00 target price and Accumulate",
    "recommendation for Kreate following the Q4 report. In 2024,",
    "Kreate was able to improve margins and this year, revenue",
    "growth will drive earnings growth. Beyond the subdued",
    "short-term market outlook, the expected return is attractive",
    "thanks to earnings growth and the dividend.",
  ].join("\n")));
  assert.ok(!output.includes("2026thanks"));
  assert.ok(!output.includes("10increased"));
  const proseEnd = output.indexOf("which supports our recommendation.");
  assert.ok(proseEnd > 0);
  for (const text of ["\n2024\n", "\n275.5\n", "\n295.6\n", "\nRevenue\n", "\nGuidance\n"]) {
    assert.ok(output.indexOf(text) > proseEnd, text);
  }
});

it("reads three paired paragraph bands through the retained command", async () => {
  const doc = PdfDocument.create();
  const page = doc.addPage([612, 792]);
  const expected: string[] = [];
  for (let band = 0; band < 3; band++) for (const [column, x] of [["Left", 52], ["Right", 311]] as const) {
    const lines = [`${column} ${band} first`, `${column} ${band} second`];
    expected.push(lines.join("\n"));
    for (const [row, text] of lines.entries()) page.drawText(text, { x, y: 700 - band * 80 - row * 13, size: 11 });
  }
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.pdf", doc.save());
  const args = createCommandArguments(["/input.pdf", "-"]);
  const chunks: Uint8Array[] = [];
  const result = await createPdftotextCommand().execute({
    command: "pdftotext", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(Buffer.concat(chunks).toString(), expected.join("\n\n") + "\n\n\f");
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});

it("keeps embedded numeric table rows together through the retained command", async () => {
  const doc = PdfDocument.create();
  const page = doc.addPage([612, 792]);
  const rows = [["Region", "LL Events", "Fraction"], ["No Cuts", "1413", "0.058"], ["LL-Enhanced", "43", "0.257"]];
  page.drawText("Prose before the table", { x: 27, y: 730, size: 10 });
  for (const [row, cells] of rows.entries()) for (const [column, text] of cells.entries()) {
    page.drawText(text, { x: 27 + column * 180, y: 700 - row * 14, size: 10 });
  }
  page.drawText("Prose after the table", { x: 27, y: 650, size: 10 });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.pdf", doc.save());
  const args = createCommandArguments(["/input.pdf", "-"]);
  const chunks: Uint8Array[] = [];
  const result = await createPdftotextCommand().execute({
    command: "pdftotext", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } },
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(Buffer.concat(chunks).toString().trim().split("\n").filter(Boolean), [
    "Prose before the table", ...rows.flat(), "Prose after the table",
  ]);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
