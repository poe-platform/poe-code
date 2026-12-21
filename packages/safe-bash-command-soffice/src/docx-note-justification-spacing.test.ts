import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync } from "./index.js";
import baselines from "./fixtures/docx-note-justification/baselines.json" with {type: "json"};

// Retain only compact geometry; paired controls share the matrix's conversion.
const outputs = new Map<string, ReturnType<typeof convert>>();
async function convert(mode: "sync" | "command", name: string) {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-justification/${name}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(mode === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const lines: {text: string; top: number; x: number[]}[] = [];
    for (const glyph of pdf.getPage(0).evaluateDisplayList().glyphs) {
      const top = 792 - glyph.baselineY;
      if (!lines.length || Math.abs(lines.at(-1)!.top - top) > 0.1) {
        lines.push({text: "", top, x: []});
      }
      if (glyph.unicode.trim()) {
        lines.at(-1)!.text += glyph.unicode;
        lines.at(-1)!.x.push(glyph.matrix[4]);
      }
    }
    return lines;
  } finally { await fs.destroy(); }
}

function linesFor(mode: "sync" | "command", name: string) {
  const key = `${mode}:${name}`;
  let lines = outputs.get(key);
  if (!lines) {lines = convert(mode, name); outputs.set(key, lines);}
  return lines;
}

// Recorded @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev 24.8.8.0.0 output,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1, including paired left controls.
// Check every visible glyph, rather than only the justified line's right edge.
// The left controls already differ by up to 0.392pt in font advances and margins;
// allow that same discrepancy plus two twips for both alignments.
for (const mode of ["sync", "command"] as const)
for (const [name, expected] of Object.entries(baselines))
it(`${mode} matches WASM note justification spacing: ${name}`, async () => {
  const lines = await linesFor(mode, name);
  assert.deepEqual(lines.map(line => line.text), expected.map(line => line.text));
  for (const [index, line] of lines.entries()) {
    const reference = expected[index]!;
    assert.ok(Math.abs(line.top - reference.top) < 0.1, `line ${index} baseline: ${line.top} vs ${reference.top}`);
    const error = Math.max(...line.x.map((x, i) => Math.abs(x - reference.x[i]!)));
    assert.ok(error < 0.5, `line ${index} visible glyph X error: ${error}pt`);
    // Recorded mixed-note gaps and real size boundaries match the physical grid.
    if (name.startsWith("justify-gap-endnote-") && name.endsWith("-mixed") && index >= 4)
      assert.ok(error < 0.001, `line ${index} mixed-note glyph X error: ${error}pt`);
    // The original long controls straddle a whole-twip expansion boundary.
    // Compare actual paired outputs: PDF width corrections preserve layout
    // advances and must not be mistaken for justification expansion.
    const justified = name.startsWith("justify-gap-") ? name.includes("-both-")
      : !name.endsWith("left") && !name.endsWith("left-control");
    if (justified && line.text.includes("Beforenotetext")) {
      const leftName = name.startsWith("justify-gap-") ? name.replace("-both-", "-left-")
        : name.startsWith("justify-returned-") ? `${name}-left-control`
        : name.includes("footnote") ? "note-justify-footnote-left" : "note-justify-endnote-left";
      const left = baselines[leftName as keyof typeof baselines][index]!;
      assert.equal(left.text, reference.text, "paired left control has matching text");
      const actualLeft = (await linesFor(mode, leftName))[index]!;
      assert.equal(actualLeft.text, line.text);
      const error = Math.max(...line.x.map((x, i) => Math.abs((x - actualLeft.x[i]!) - (reference.x[i]! - left.x[i]!))));
      assert.ok(error < 0.3, `line ${index} justification expansion error: ${error}pt`);
    }
  }
});
