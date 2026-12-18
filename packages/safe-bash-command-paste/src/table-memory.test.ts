import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createPasteCommand } from "./index.js";

for (const serial of [false, true])
test("paste releases consumed table records under a finite owning budget", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/empty", new Uint8Array());
  let live = 0, peak = 0, output = "", errors = "";
  const result = await createPasteCommand().execute({
    command: "paste", args: [...(serial ? ["-s"] : []), "-", "-"], cwd: "/", env: { LC_ALL: "C" }, fs,
    stdin: { async *[Symbol.asyncIterator]() {
      for (let index = 0; index < 32; index++) yield Uint8Array.of(97, 10);
    } },
    stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
    memoryBudget: { reserve(size) {
      assert.ok(live + size <= 16400, `retained ${live} bytes before requesting ${size}`);
      live += size; peak = Math.max(peak, live);
      let released = false;
      return () => { assert.equal(released, false); released = true; live -= size; };
    } },
  });
  assert.equal(result.exitCode, 0, errors);
  assert.equal(errors, "");
  assert.ok(output.includes("a"));
  assert.ok(peak >= 16384);
  assert.equal(live, 0);
});
