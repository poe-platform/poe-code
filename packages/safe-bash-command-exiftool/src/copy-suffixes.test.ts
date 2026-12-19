import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createExiftoolCommand } from "./command.js";
import { outputPath } from "./paths.js";
import { Resources } from "./resources.js";
import { fixture } from "../tests/fixtures.js";

const letters = [..."abcdefghijklmnopqrstuvwxyz", "aa", "ab"];

// ExifTool 13.59, 2200871d9cef988051d2a99d67df3bda6cbb30a8:
// NextUnusedFilename increments the alphabetical suffix with Perl ++.
for (const modifier of ["l", "u"]) for (const omitFirst of [false, true]) {
  for (const count of [0, 1, 25, 26, 27]) {
    const format = "out/R%" + (omitFirst ? "-" : ".") + modifier + "c.png";
    test(`${format} preserves copies and selects the next suffix after ${count} collisions`, async t => {
      const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
      const original = fixture("source"), occupied = fixture("existing copy");
      const names = letters.map((letter, index) => "R" + (omitFirst && index === 0 ? "" :
        (omitFirst ? "-" : "") + (modifier === "u" ? letter.toUpperCase() : letter)) + ".png");
      await mkdirFusePath(fs, "/out");
      await writeFuseFile(fs, "/Rose.PNG", original);
      for (const name of names.slice(0, count)) await writeFuseFile(fs, "/out/" + name, occupied);
      let stdout = "", stderr = "";
      const result = await createExiftoolCommand().execute({
        command: "exiftool", args: ["-o", format, "Rose.PNG"], fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(stdout, "    1 image files copied\n");
      assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry => new TextDecoder().decode(entry.name)).sort(), names.slice(0, count + 1).sort());
      assert.deepEqual(await readFuseFile(fs, "/out/" + names[count]), original);
      assert.deepEqual(await readFuseFile(fs, "/Rose.PNG"), original);
      for (const name of names.slice(0, count)) assert.deepEqual(await readFuseFile(fs, "/out/" + name), occupied);
    });
  }
}

test("alphabetical suffixes carry into a third letter and retain minimum padding", () => {
  const signal = new AbortController().signal;
  for (const [copy, expected] of [[25, "z"], [26, "aa"], [27, "ab"], [701, "zz"], [702, "aaa"]] as const) {
    assert.equal(outputPath("%.lc", "Rose.PNG", copy, new Resources({ signal })).path, expected);
    assert.equal(outputPath("%.3uc", "Rose.PNG", copy, new Resources({ signal })).path, expected.toUpperCase().padStart(3, "A"));
  }
});

test("alphabetical formatting admits work and scratch before allocating suffixes", t => {
  const signal = new AbortController().signal;
  const characters = t.mock.method(String, "fromCharCode");
  for (const limits of [{ maxWork: 30 }, { maxRetainedBytes: 100 }]) {
    assert.throws(() => outputPath("%.lc", "Rose.PNG", 26, new Resources({ signal, ...limits })), /budget/);
  }
  assert.equal(characters.mock.callCount(), 0);
});

test("cancellation during alphabetical collisions preserves every file", async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  const original = fixture("source"), occupied = fixture("existing copy");
  await mkdirFusePath(fs, "/out");
  await writeFuseFile(fs, "/Rose.PNG", original);
  for (const letter of letters.slice(0, 26)) await writeFuseFile(fs, "/out/R" + letter + ".png", occupied);
  const controller = new AbortController(), reason = new Error("cancel copy collision");
  const publish = fs.publish!.bind(fs);
  let attempts = 0;
  fs.publish = async (...args) => {
    try { return await publish(...args); }
    finally { if (++attempts === 26) controller.abort(reason); }
  };
  await assert.rejects(async () => createExiftoolCommand().execute({
    command: "exiftool", args: ["-o", "out/R%.lc.png", "Rose.PNG"], fs, cwd: "/", env: {},
    signal: controller.signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} },
  }), error => error === reason);
  assert.equal(attempts, 26);
  assert.equal((await readFuseDirectory(fs, "/out")).length, 26);
  assert.deepEqual(await readFuseFile(fs, "/Rose.PNG"), original);
  for (const letter of letters.slice(0, 26)) assert.deepEqual(await readFuseFile(fs, "/out/R" + letter + ".png"), occupied);
});
