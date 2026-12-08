import assert from "node:assert/strict";
import test from "node:test";
import { toByteSource } from "../../../src/contracts/index.js";
import { createTextProgramCommands } from "../../../src/commands/text-programs/index.js";
import { makeFileSystem, runVirtual } from "./helpers.js";

test("getline retains execution and record buffer limits instead of converting them to I/O status", async () => {
  const actual = await runVirtual("awk", { args: ['BEGIN{print (getline value < "extra")}'], files: { extra: "x".repeat(256) } }, { maxBufferBytes: 64 });
  assert.equal(actual.exitCode, 2);
  assert.match(actual.stderr.toString(), /buffer limit/u);
  assert.equal(actual.stdout.length, 0);
});

test("getline rejects an empty filename instead of reporting successful EOF", async () => {
  const actual = await runVirtual("awk", { args: ['BEGIN{getline value < ""}'] });
  assert.notEqual(actual.exitCode, 0);
  assert.equal(actual.stdout.length, 0);
});

test("getline bounds retained file cursors and close permits reuse", async () => {
  const files = Object.fromEntries(Array.from({ length: 257 }, (_, index) => [`input-${index}`, "value\n"]));
  const exhausted = await runVirtual("awk", { args: ['BEGIN{for(fileIndex=0;fileIndex<257;fileIndex++)getline value < ("input-" fileIndex)}'], files }, { maxGetlineFiles: 256 });
  assert.equal(exhausted.exitCode, 2);
  assert.match(exhausted.stderr.toString(), /open-file limit/u);
  const reused = await runVirtual("awk", { args: ['BEGIN{for(fileIndex=0;fileIndex<257;fileIndex++){file="input-" fileIndex;getline value < file;close(file)}print value}'], files });
  assert.equal(reused.exitCode, 0, reused.stderr.toString());
  assert.equal(reused.stdout.toString(), "value\n");
});

test("getline closes partial files on successful early exit", async () => {
  const fs = await makeFileSystem({ extra: "first\nsecond\n" });
  let closed = false;
  const release = fs.fuse!.release.bind(fs.fuse!);
  fs.fuse!.release = async (...args) => { closed = true; await release(...args); };
  const definition = createTextProgramCommands().find(command => command.name === "awk")!;
  const result = await definition.execute({ command: "awk", args: ['BEGIN{getline value < "extra";exit}'], cwd: "/work", env: {}, fs: fs.fuse!,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }, signal: new AbortController().signal });
  assert.equal(result.exitCode, 0);
  assert.equal(closed, true);
});

for (const args of [
  ['BEGIN{getline value < "extra"}'],
  ['{print}', 'extra'],
  ['-F:', '{print}', 'extra'],
]) test(`awk drains admitted native reads and preserves cancellation: ${args.join(" ")}`, async () => {
  const fs = await makeFileSystem({ extra: "unused\n" });
  const controller = new AbortController();
  const reason = new Error("cancel getline");
  let rejectRead!: (error: Error) => void, entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  fs.fuse!.read = async () => { entered(); return new Promise<Uint8Array>((_resolve, reject) => { rejectRead = reject; }); };
  let releases = 0;
  const release = fs.fuse!.release.bind(fs.fuse!);
  fs.fuse!.release = async (...args) => { releases++; await release(...args); };
  const definition = createTextProgramCommands().find(command => command.name === "awk")!;
  const execution = Promise.resolve(definition.execute({ command: "awk", args, cwd: "/work", env: {}, fs: fs.fuse!,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }, signal: controller.signal }));
  let settled = false;
  void execution.then(() => { settled = true; }, () => { settled = true; });
  await started;
  try {
    controller.abort(reason);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(settled, false);
  } finally { rejectRead(new Error("late native rejection")); }
  await assert.rejects(execution, error => error === reason);
  assert.equal(releases, 1);
});
