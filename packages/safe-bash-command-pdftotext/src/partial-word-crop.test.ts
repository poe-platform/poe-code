import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PdfDocument, cosArray, cosNumber, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, extractPdfToTextBytes } from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/partial-word-crop.pdf", import.meta.url)));
// Recorded Poppler 24.02.0 results: Courier at 20 pt, x=40, advance=12.
const cases = [
  [1, ["-x", "76", "-W", "200", "-H", "200"], "CDEFGHIJ"],
  [1, ["-W", "88", "-H", "200"], "ABCDE"],
  [1, ["-x", "76", "-W", "48", "-H", "200"], "CDEFGH"],
  [1, ["-W", "75", "-H", "200"], "ABC"],
  [1, ["-r", "144", "-x", "152", "-W", "96", "-H", "400"], "CDEFGH"],
  [2, ["-x", "76", "-W", "48", "-H", "200"], "CDEFGH"],
  [1, [], "ABCDEFGHIJ"],
  [2, [], "ABCDEFGHIJ"],
  [1, ["-x", "200", "-W", "50", "-H", "200"], ""],
  [1, ["-W", "300", "-y", "90", "-H", "1"], ""],
] as const;

for (const retained of [false, true]) {
  async function extract(flags: readonly string[], bytes: Uint8Array = input) {
    if (!retained) return extractPdfToTextBytes(bytes, flags);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.pdf", bytes);
      await writeFuseFile(fs, "/out.txt", new TextEncoder().encode("KEEP"));
      const args = createCommandArguments([...flags, "/input.pdf", "/out.txt"]);
      let stderr = "";
      let admitted = 0;
      const result = await createPdftotextCommand().execute({
        command: "pdftotext", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        memoryBudget: { reserve(bytes) { admitted += bytes; assert.ok(admitted <= 64 * 1024 * 1024); return () => { admitted -= bytes; }; } },
        stdout: { async write() { assert.fail("file output must not write stdout"); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(admitted, 0);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), bytes);
      return { ...result, stderr, output: new TextDecoder().decode(await readFuseFile(fs, "/out.txt")) };
    } finally { await fs.destroy(); }
  }

  for (const [page, flags, text] of cases) {
    test(`ordinary crop selects partial words: page ${page}, ${flags.join(" ")}, retained=${retained}`, async () => {
      const result = await extract(["-f", String(page), "-l", String(page), ...flags]);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.output, text ? `${text}\n\n\f` : "\f");
    });
  }
  test(`ordinary crop keeps MediaBox boundaries and ignores CropBox, retained=${retained}`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([200, 100]);
    dictSet(page.pageDict, "CropBox", cosArray([100, 0, 200, 100].map(value => cosNumber(value))));
    page.drawText("Visible", { x: 20, y: 50, size: 12 });
    page.drawText("Outside", { x: 400, y: 50, size: 12 });
    const bytes = doc.save();
    for (const flags of [["-W", "600", "-H", "100"], ["-cropbox", "-W", "600", "-H", "100"]]) {
      assert.equal((await extract(flags, bytes)).output, "Visible\n\n\f");
    }
    for (const flags of [["-x", "300", "-W", "300", "-H", "100"], ["-y", "200", "-W", "200", "-H", "100"]]) {
      assert.equal((await extract(flags, bytes)).output, "\f");
    }
  });
  for (const [mode, expected] of [["-raw", "CDEFGH\f"], ["-layout", "CDEFGH\n\f"]] as const) {
    test(`${mode} applies partial-word selection, retained=${retained}`, async () => {
      const result = await extract(["-f", "1", "-l", "1", mode, "-x", "76", "-W", "48", "-H", "200"]);
      assert.equal(result.exitCode, 0);
      assert.equal(result.output, expected);
    });
  }
  for (const mode of ["-bbox", "-bbox-layout", "-tsv"]) {
    test(`${mode} retains whole-word crop selection, retained=${retained}`, async () => {
      for (const [flags, included] of [
        [["-x", "76", "-W", "48", "-H", "200"], true],
        [["-W", "88", "-H", "200"], false],
      ] as const) {
        const result = await extract(["-f", "1", "-l", "1", mode, ...flags]);
        assert.equal(result.exitCode, 0);
        assert.equal(result.output.includes("ABCDEFGHIJ"), included);
        assert.ok(!result.output.includes(">CDEFGH<"));
      }
    });
  }
}
