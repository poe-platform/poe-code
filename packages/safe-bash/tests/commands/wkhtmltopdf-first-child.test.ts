import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { wkhtmltopdfCommands } from "../../src/commands/wkhtmltopdf/index.js";

test("bundled renderer accepts first-child text colors in tables and paragraphs", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(wkhtmltopdfCommands());
  try {
    await writeFuseFile(fs, "/input.html", new TextEncoder().encode(`<html><head><style>
      th:first-child, p:first-child { color:red }
    </style></head><body><table><tr><th>First</th><th>Second</th></tr></table>
      <section><p>First</p><p>Second</p></section></body></html>`));
    const result = await shell.exec("wkhtmltopdf -q /input.html /output.pdf");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode((await readFuseFile(fs, "/output.pdf")).subarray(0, 5)), "%PDF-");
  } finally { await shell.dispose(); }
});
