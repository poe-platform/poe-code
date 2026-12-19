import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { standardCommands } from "../../src/commands/index.js";
import { structuredCommands } from "../../src/commands/structured/index.js";
import { qpdfCommands } from "../../src/commands/qpdf/index.js";
import { pdftoppmCommands, preloadPopplerWasm } from "../../src/commands/pdftoppm/index.js";

test("default jq and PDF plugins execute upstream Wasm inside shell substitutions", async () => {
  await preloadPopplerWasm();
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(standardCommands()).use(structuredCommands()).use(qpdfCommands()).use(pdftoppmCommands());
  try {
    const jq = await shell.exec('printf "%s" "$(jq --version)"');
    assert.equal(jq.exitCode, 0, jq.stderr);
    assert.equal(jq.stdout, "jq-1.8.2");
    const qpdf = await shell.exec('printf "%s" "$(qpdf --version)"');
    assert.equal(qpdf.exitCode, 0, qpdf.stderr);
    assert.ok(qpdf.stdout.startsWith("qpdf version 12.4.3\n"), qpdf.stdout);
    const cairo = await shell.exec('pdftocairo -v');
    assert.equal(cairo.exitCode, 0, cairo.stderr);
    assert.ok(cairo.stderr.startsWith("pdftocairo version 26.12.0\n"), cairo.stderr);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
