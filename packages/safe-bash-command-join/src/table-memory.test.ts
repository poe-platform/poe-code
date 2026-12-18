import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createJoinCommand } from "./index.js";


test("join releases consumed table records under a finite owning budget", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/empty", new Uint8Array());
  let live = 0, peak = 0, output = "", errors = "";
  const result = await createJoinCommand().execute({
    command: "join", args: ["-a1", "--nocheck-order", "-", "/empty"], cwd: "/", env: { LC_ALL: "C" }, fs,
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

test("join retains duplicate groups and order keys until their last use", async () => {
  const fs = createMemoryFuseFileSystem();
  const keys = ["a", "b", "c", "d", "e", "f", "g", "h"];
  await writeFuseFile(fs, "/right", new TextEncoder().encode(keys.map(key => `${key} R\n`).join("")));
  let live = 0, output = "", errors = "";
  const result = await createJoinCommand().execute({
    command: "join", args: ["--check-order", "-", "/right"], cwd: "/", env: { LC_ALL: "C" }, fs,
    stdin: { async *[Symbol.asyncIterator]() {
      for (const key of keys) for (const value of ["L", "M"]) yield new TextEncoder().encode(`${key} ${value}\n`);
    } },
    stdout: { async write(bytes) {
      if (!output) assert.ok(live >= 16384 + 32 + 8, "both duplicate rows stay admitted during output");
      output += new TextDecoder().decode(bytes);
    } },
    stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
    memoryBudget: { reserve(size) {
      assert.ok(live + size <= 16448, `retained ${live} before requesting ${size}`);
      live += size;
      return () => { live -= size; };
    } },
  });
  assert.equal(result.exitCode, 0, errors);
  assert.equal(errors, "");
  assert.equal(output, keys.flatMap(key => [`${key} L R\n`, `${key} M R\n`]).join(""));
  assert.equal(live, 0);
});
