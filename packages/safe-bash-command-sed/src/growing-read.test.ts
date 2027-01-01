import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource } from "safe-bash-contracts";
import { createSedCommand } from "./index.js";

// Recorded GNU sed 4.9 results. Maintained tests do not invoke native sed.
for (const writer of ["w", "W"]) for (const separator of ["\n", "\0"]) {
  for (const terminated of [false, true]) for (const named of [false, true]) {
    test(`sed R follows ${writer}: separator=${JSON.stringify(separator)}, terminated=${terminated}, named=${named}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = `a${separator}b${terminated ? separator : ""}`;
      await writeFuseFile(fs, "/input", Buffer.from(input));
      let stdout = "", stderr = "";
      const result = await createSedCommand().execute({
        command: "sed", args: ["-nu", ...(separator === "\0" ? ["-z"] : []), "-e", `${writer} out`, "-e", "R out", ...(named ? ["input"] : [])],
        cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(named ? "" : input),
        stdout: { async write(chunk) { stdout += Buffer.from(chunk).toString(); } },
        stderr: { async write(chunk) { stderr += Buffer.from(chunk).toString(); } },
      });
      assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: input, stderr: "" });
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), input);
      assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), input);
    });
  }
}

for (const stop of ["EOF", "quit", "cancel", "read failure", "release failure", "stdout failure", "limit"] as const) {
  test(`sed R releases its retained reader after ${stop}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/read", Buffer.from(stop === "limit" ? "x\n".repeat(33) : "x\ny\n"));
    const open = fs.open.bind(fs), release = fs.release.bind(fs);
    const lookup = fs.lookup.bind(fs), forget = fs.forget.bind(fs), read = fs.read.bind(fs);
    let opens = 0, releases = 0, retained = 0;
    fs.lookup = async (...args) => { const entry = await lookup(...args); retained++; return entry; };
    fs.forget = async (...args) => { await forget(...args); retained -= args[1]; };
    fs.open = async (...args) => { const handle = await open(...args); opens++; return handle; };
    fs.release = async (...args) => {
      await release(...args);
      releases++;
      if (stop === "release failure") throw new FsError("EIO", { message: stop });
    };
    fs.read = async (...args) => {
      if (stop === "read failure") throw new FsError("EIO", { message: stop });
      return read(...args);
    };
    const controller = new AbortController();
    const reason = new Error("cancelled");
    let stderr = "";
    const running = Promise.resolve(createSedCommand({ maxBufferBytes: 64 }).execute({
      command: "sed", args: ["-nu", "-e", "R /read", ...(stop === "quit" ? ["-e", "Q"] : [])],
      cwd: "/", env: {}, fs, signal: controller.signal, stdin: toByteSource("a\nb\nc\n"),
      stdout: { async write() {
        if (stop === "cancel") controller.abort(reason);
        if (stop === "stdout failure") throw new FsError("EIO", { message: stop });
      } },
      stderr: { async write(chunk) { stderr += Buffer.from(chunk).toString(); } },
    }));
    if (stop === "cancel") await assert.rejects(running, error => error === reason);
    else {
      const result = await running;
      assert.equal(result.exitCode, stop === "EOF" || stop === "quit" ? 0 : 4, stderr);
      if (stop.includes("failure")) assert.ok(stderr.includes(stop), stderr);
      if (stop === "limit") assert.match(stderr, /input file byte limit/);
    }
    assert.equal(opens, 1);
    assert.equal(releases, 1);
    assert.equal(retained, 0);
  });
}

test("sed R accounts for each newly appended byte", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const readTotals: number[] = [];
  let stderr = "";
  const result = await createSedCommand({ maxBufferBytes: 64 }).execute({
    command: "sed", args: ["-nu", "-e", "w out", "-e", "R out"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource("a\n".repeat(40)),
    inputBudget: { maxBytes: 100, check(total) { readTotals.push(total); } },
    stdout: { async write() {} },
    stderr: { async write(chunk) { stderr += Buffer.from(chunk).toString(); } },
  });
  assert.equal(result.exitCode, 4, stderr);
  assert.match(stderr, /input file byte limit/);
  assert.deepEqual(readTotals, [...Array.from({ length: 32 }, (_, index) => 2 * (index + 1)), 65]);
});

for (const [name, flags, script, expected, output] of [
  ["repeated R reaches sticky EOF", "-nu", ["w out", "R out", "R out"], "a\n", "a\nb\n"],
  ["EOF before any write", "-nu", ["R out", "w out"], "", "a\nb\n"],
  ["buffered writes stay invisible", "-n", ["w out", "R out"], "", "a\nb\n"],
  ["lowercase r reads the current file", "-nu", ["w out", "r out"], "a\na\nb\n", "a\nb\n"],
  ["default output precedes R", "-u", ["w out", "R out"], "a\na\nb\nb\n", "a\nb\n"],
  ["shared writes retain ordering", "-nu", ["w out", "s/a/A/", "W out", "R out"], "a\nA\n", "a\nA\nb\nb\n"],
] as const) test(`sed growing-file control: ${name}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let stdout = "", stderr = "";
  const result = await createSedCommand().execute({
    command: "sed", args: [flags, ...script.flatMap(expression => ["-e", expression])],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource("a\nb\n"),
    stdout: { async write(chunk) { stdout += Buffer.from(chunk).toString(); } },
    stderr: { async write(chunk) { stderr += Buffer.from(chunk).toString(); } },
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), output);
});

for (const writer of ["w", "W"]) for (const separator of ["\n", "\0"]) {
  test(`sed separate files rewind growing ${writer} output: ${JSON.stringify(separator)}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/one", Buffer.from(`a${separator}b${separator}`));
    await writeFuseFile(fs, "/two", Buffer.from(`c${separator}d${separator}`));
    let stdout = "", stderr = "";
    const result = await createSedCommand().execute({
      command: "sed", args: ["-nus", ...(separator === "\0" ? ["-z"] : []), "-e", `${writer} out`, "-e", "R out", "one", "two"],
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(chunk) { stdout += Buffer.from(chunk).toString(); } },
      stderr: { async write(chunk) { stderr += Buffer.from(chunk).toString(); } },
    });
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: `a${separator}b${separator}a${separator}b${separator}`, stderr: "" });
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), `a${separator}b${separator}c${separator}d${separator}`);
  });
}
