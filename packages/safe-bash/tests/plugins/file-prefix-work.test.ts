import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { fileCommands } from "../../src/commands/file/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled file classifies a PNG within the signature work allowance and closes stdin", async () => {
  const bytes = new Uint8Array(128);
  bytes.set(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9WQAAAAASUVORK5CYII=", "base64"));
  const shell = new Shell({ fs: await fixture({}) }).use(fileCommands({ limits: { maxSteps: 128 } }));
  let closed = false;
  const stdin = (async function* () {
    try { yield bytes; throw new Error("read beyond conclusive PNG signature"); }
    finally { closed = true; }
  })();
  try {
    const result = await shell.exec("file -b --mime-type -", { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "image/png\n");
    assert.equal(result.stderr, "");
    assert.equal(closed, true);
  } finally { await shell.dispose(); }
});
