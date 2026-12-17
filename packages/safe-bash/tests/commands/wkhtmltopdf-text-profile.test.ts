import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { wkhtmltopdfCommands } from "../../src/commands/wkhtmltopdf/index.js";

const encoder = new TextEncoder();

test("bundled renderer rejects bidi layout and retains ordinary left-to-right text", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(wkhtmltopdfCommands());
  const original = encoder.encode("existing PDF");
  await writeFuseFile(fs, "/input.html", encoder.encode('<p dir="rtl">ASCII</p>'));
  await writeFuseFile(fs, "/output.pdf", original);
  try {
    const unsupported = await shell.exec("wkhtmltopdf /input.html /output.pdf");
    assert.equal(unsupported.exitCode, 1);
    assert.ok(unsupported.stderr.includes("UNSUPPORTED_CAPABILITY"), unsupported.stderr);
    assert.ok(unsupported.stderr.includes("bidirectional"), unsupported.stderr);
    assert.deepEqual(await readFuseFile(fs, "/output.pdf"), original);

    await writeFuseFile(fs, "/input.html", encoder.encode('<p dir="ltr">ASCII</p>'));
    const supported = await shell.exec("wkhtmltopdf /input.html /output.pdf");
    assert.equal(supported.exitCode, 0, supported.stderr);
    assert.equal(new TextDecoder().decode((await readFuseFile(fs, "/output.pdf")).subarray(0, 5)), "%PDF-");
  } finally { await shell.dispose(); }
});
