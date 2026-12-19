import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createExiftoolCommand, type ExiftoolCommandOptions } from "./command.js";
import { inspectPng, pngChunk } from "./png.js";
import { Resources } from "./resources.js";
import { fixture } from "../tests/fixtures.js";

async function setup(checkBudget: () => void, options?: ExiftoolCommandOptions) {
  const fs = createMemoryFuseFileSystem();
  const original = fixture("old");
  await writeFuseFile(fs, "/in.png", original);
  await writeFuseFile(fs, "/destination.png", new TextEncoder().encode("original"));
  let stdout = "", stderr = "", reads = 0, publications = 0, checks = 0, checksAtPublish = 0;
  const read = fs.read.bind(fs), publish = fs.publish!.bind(fs);
  fs.read = async (...args) => { reads++; return read(...args); };
  fs.publish = async (...args) => { if (!publications++) checksAtPublish = checks; return publish(...args); };
  const execute = async (args = ["-overwrite_original", "-Title=Sun", "in.png"]) => {
    const carrier = createCommandArguments(args);
    return createExiftoolCommand(options).execute({
      command: "exiftool", args: carrier.args, argumentValues: carrier,
      fs, cwd: "/", env: {}, signal: new AbortController().signal, checkBudget() { checks++; checkBudget(); },
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
  };
  return { fs, original, execute,
    observed: () => ({ stdout, stderr, reads, publications, checksAtPublish }),
    async unchanged() {
      assert.equal(publications, 0);
      assert.equal(stdout, "");
      assert.equal(stderr, "");
      assert.deepEqual(await readFuseFile(fs, "/in.png"), original);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/destination.png")), "original");
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["destination.png", "in.png"]);
    },
  };
}

test("owner refusal precedes image reads, edits and output", async () => {
  const sentinel = new Error("owner refused");
  let calls = 0;
  const run = await setup(() => { calls++; throw sentinel; });
  await assert.rejects(run.execute(), error => error === sentinel);
  assert.equal(calls, 1);
  assert.equal(run.observed().reads, 0);
  await run.unchanged();
});

test("one-shot owner refusal during image work propagates unchanged", async () => {
  const sentinel = new Error("later owner refusal");
  let callsAfterRead = 0;
  const run = await setup(() => {
    if (run.observed().reads && ++callsAfterRead === 12) throw sentinel;
  });
  await assert.rejects(run.execute(), error => error === sentinel);
  assert.equal(callsAfterRead, 12);
  await run.unchanged();
});

test("accepting owner permits edits and preserves local limits", async () => {
  let calls = 0;
  const run = await setup(() => { calls++; });
  assert.deepEqual(await run.execute(), { exitCode: 0 });
  assert.ok(calls > 12);
  assert.equal(run.observed().publications, 1);
  assert.equal(run.observed().stdout, "    1 image files updated\n");
  assert.equal(run.observed().stderr, "");
  assert.notDeepEqual(await readFuseFile(run.fs, "/in.png"), run.original);
  const limited = await setup(() => { calls++; }, { limits: { maxInputBytes: 1 } });
  await assert.rejects(limited.execute(), /input budget exceeded/);
  await limited.unchanged();
});

for (const args of [
  ["-overwrite_original", "-Title=Sun", "in.png"],
  ["-Title=Sun", "in.png"],
  ["-o", "new.png", "-Title=Sun", "in.png"],
]) test(`owner refusal immediately before publication preserves files: ${args.join(" ")}`, async () => {
  const accepted = await setup(() => {});
  assert.deepEqual(await accepted.execute(args), { exitCode: 0 });
  const beforePublish = accepted.observed().checksAtPublish;
  const sentinel = new Error("publication refused");
  let calls = 0;
  const refused = await setup(() => { if (++calls === beforePublish) throw sentinel; });
  await assert.rejects(refused.execute(args), error => error === sentinel);
  assert.equal(calls, beforePublish);
  await refused.unchanged();
});

test("large PNG payloads consult the owner within a chunk", () => {
  const image = fixture();
  const input = (size: number) => new Uint8Array([
    ...image.subarray(0, 33), ...pngChunk("IDAT", new Uint8Array(size)), ...image.subarray(-12),
  ]);
  let smallChecks = 0, largeChecks = 0;
  const signal = new AbortController().signal;
  inspectPng(input(1), new Resources({ signal }, () => { smallChecks++; }));
  const large = input(4 * 65536);
  inspectPng(large, new Resources({ signal }, () => { largeChecks++; }));
  assert.ok(largeChecks >= smallChecks + 4);
  const sentinel = new Error("chunk refused");
  let checks = 0;
  assert.throws(() => inspectPng(large, new Resources({ signal }, () => {
    if (++checks === smallChecks + 1) throw sentinel;
  })), error => error === sentinel);
});
