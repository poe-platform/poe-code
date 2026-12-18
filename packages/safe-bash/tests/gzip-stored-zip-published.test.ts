import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGzipCommand } from "../src/commands/gzip/index.js";

test("bundled gzip decodes and tests stored ZIP entries from fragmented stdin", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = Buffer.from("504b0304140000000000000000008b9ed9d301000000010000000000000041", "hex");
  for (const flag of ["-dc", "-t"]) {
    const stdout: Uint8Array[] = [];
    let stderr = "", closed = 0;
    const result = await createGzipCommand().execute({
      command: "gzip", args: [flag], cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () {
        try { for (const byte of fixture) yield Uint8Array.of(byte); }
        finally { closed++; }
      })(),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(Buffer.concat(stdout).toString(), flag === "-dc" ? "A" : "");
    assert.equal(closed, 1);
  }
});
