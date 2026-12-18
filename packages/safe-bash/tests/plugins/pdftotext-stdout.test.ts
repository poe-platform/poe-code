import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createPdftotextCommand } from "../../src/commands/pdftotext/index.js";
import { createCommandArguments } from "../../src/contracts/index.js";

test("published pdftotext preserves stdout chunks retained by an SDK sink", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const document = PdfDocument.create(), page = document.addPage();
    page.drawText("first line", { x: 20, y: 100, size: 12 });
    page.drawText("second line", { x: 20, y: 80, size: 12 });
    await writeFuseFile(fs, "/input.pdf", document.save());
    const arguments_ = createCommandArguments(["-raw", "/input.pdf", "-"]);
    const chunks: Uint8Array[] = [];
    const result = await createPdftotextCommand().execute({
      command: "pdftotext", args: arguments_.args, argumentValues: arguments_, cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { chunks.push(bytes); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(chunks.map(bytes => new TextDecoder().decode(bytes)), ["first line\n", "second line\f"]);
  } finally { await fs.destroy(); }
});
