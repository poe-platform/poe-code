import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createExiftoolCommand } from "../../src/commands/exiftool/index.js";

test("bundled exiftool consults the owner before editing PNG metadata", async () => {
  const original = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.png", original);
  const reason = new Error("owner refused");
  let refuse = true, checks = 0, stdout = "", stderr = "";
  const execute = async () => createExiftoolCommand().execute({
    command: "exiftool", args: ["-overwrite_original", "-Title=Sun", "in.png"],
    fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; if (refuse) throw reason; },
  });
  await assert.rejects(execute, error => error === reason);
  assert.equal(checks, 1);
  assert.equal(stdout, "");
  assert.equal(stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/in.png"), original);
  refuse = false;
  assert.deepEqual(await execute(), { exitCode: 0 });
  assert.ok(checks > 2);
  assert.equal(stdout, "    1 image files updated\n");
  assert.equal(stderr, "");
  assert.notDeepEqual(await readFuseFile(fs, "/in.png"), original);
});
