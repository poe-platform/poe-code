import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

test("soffice RTF Text export preserves paragraph separators without a fallback", async () => {
  const shell = new RustWasmBash({
    cwd: "/",
    forceNative: true,
    env: { LC_ALL: "C.UTF-8" },
    files: { "/sample.rtf": String.raw`{\rtf1\ansi \par First\par Second\par\par Last\par\par}` },
  });
  try {
    const result = await shell.exec("soffice --headless --convert-to txt:Text sample.rtf");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(shell._companion, null);
    assert.deepEqual(
      Buffer.from(await readFuseFile(shell.fs, "/sample.txt")),
      Buffer.from("\ufeff\nFirst\nSecond\n\nLast\n\n"),
    );
  } finally {
    await shell.dispose();
  }
});
