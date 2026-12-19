import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createExiftoolCommand } from "../../src/commands/exiftool/index.js";

test("bundled exiftool admits image storage to the shared owner and releases it", async () => {
  const original = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.png", original);
  const reason = new Error("image storage refused");
  let refuse = true, calls = 0, releases = 0, live = 0, stdout = "", stderr = "";
  const execute = async () => createExiftoolCommand().execute({
    command: "exiftool", args: ["-overwrite_original", "-Title=Sun", "in.png"],
    fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { if (!refuse) assert.ok(live > original.length); stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) {
      calls++;
      if (refuse && bytes > 0) throw reason;
      live += bytes;
      return () => { releases++; live -= bytes; };
    } },
  });
  await assert.rejects(execute, error => error === reason);
  assert.equal(calls, 1);
  assert.equal(live, 0);
  assert.equal(stdout, "");
  assert.equal(stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/in.png"), original);
  refuse = false;
  assert.deepEqual(await execute(), { exitCode: 0 });
  assert.ok(calls > 2);
  assert.equal(releases, calls - 1);
  assert.equal(live, 0);
  assert.equal(stdout, "    1 image files updated\n");
  assert.equal(stderr, "");
  assert.notDeepEqual(await readFuseFile(fs, "/in.png"), original);
});
