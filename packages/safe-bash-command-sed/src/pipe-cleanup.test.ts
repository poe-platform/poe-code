import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createBytePipe, FsError, toByteSource } from "safe-bash-contracts";
import { createSedCommand } from "./index.js";

for (const scoped of [false, true]) for (const unbuffered of [false, true]) for (const records of [1000, 30000]) for (const failRelease of [false, true]) {
  test(`sed closes file input after pipe consumer exits: scoped=${scoped}, records=${records}, unbuffered=${unbuffered}, failRelease=${failRelease}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Array.from({ length: records }, (_, i) =>
      `${String(i).padStart(7, "0")}\t${i % 4 === 0 ? "ERROR" : "INFO"}\tuser${String(i % 100).padStart(3, "0")}\t${i % 1000}\t/api/resource/${i % 31}\n`).join("");
    await writeFuseFile(fs, "/log", Buffer.from(input));
    const read = fs.read.bind(fs), release = fs.release.bind(fs);
    const lookup = fs.lookup.bind(fs), forget = fs.forget.bind(fs);
    let readBytes = 0, releases = 0, retained = 0;
    fs.lookup = async (...args) => { const entry = await lookup(...args); retained++; return entry; };
    fs.forget = async (...args) => { await forget(...args); retained -= args[1]; };
    fs.read = async (...args) => { const bytes = await read(...args); readBytes += bytes.length; return bytes; };
    const releaseFailure = new FsError("EIO", { message: "close failed" });
    fs.release = async (...args) => {
      releases++;
      await release(...args);
      // A provider may finish releasing after the cancelled byte iterator returns.
      await setImmediate();
      if (failRelease) throw releaseFailure;
    };
    const pipe = createBytePipe({ highWaterMark: 65536 });
    const controller = new AbortController();
    const reason = new Error("pipeline consumer exited");
    const cleanups = new Set<() => void | Promise<void>>();
    const running = Promise.resolve(createSedCommand().execute({
      command: "sed", args: [...(unbuffered ? ["-u"] : []), "s/INFO/OK/g", "/log"], cwd: "/", env: {}, fs,
      signal: controller.signal, stdin: toByteSource(""), stdout: pipe.writable,
      stderr: { async write(chunk) { assert.ok(failRelease && Buffer.from(chunk).toString().includes("close failed")); } },
      registerCleanup(cleanup) { cleanups.add(cleanup); },
      ...(scoped ? { registerScopeCleanup(cleanup: () => void | Promise<void>) {
        cleanups.add(cleanup);
        return () => { cleanups.delete(cleanup); };
      } } : {}),
    })).then(result => ({ result }), error => ({ error }));
    try {
      const reader = pipe.readable[Symbol.asyncIterator]();
      let stdout = "";
      while (stdout.split("\n").length <= 10) {
        const next = await reader.next();
        assert.equal(next.done, false);
        stdout += Buffer.from(next.value!).toString();
      }
      assert.equal(stdout.split("\n").slice(0, 10).join("\n") + "\n",
        input.split("\n").slice(0, 10).join("\n").replaceAll("INFO", "OK") + "\n");
      await reader.return?.();
      controller.abort(reason);
      // Invocation cleanup starts as soon as the downstream stage exits, while
      // sed is still unwinding its input iterator. Callbacks run concurrently.
      const cleanupResults = await Promise.allSettled([...cleanups].map(cleanup => cleanup()));
      const outcome = await running;
      assert.ok("error" in outcome ? outcome.error === reason : outcome.result.exitCode === (failRelease ? 4 : 0));
      const failures = cleanupResults.filter(result => result.status === "rejected");
      if (failRelease && records === 30000) assert.ok(failures.length > 0, "cleanup failures must remain visible");
      for (const failure of failures) assert.equal(failure.reason, failRelease ? releaseFailure : undefined);
      assert.equal(releases, 1);
      assert.equal(retained, 0);
      if (scoped && records === 1000 && !unbuffered && !failRelease) assert.equal(cleanups.size, 0, "natural EOF retires cleanup");
      if (records === 30000) assert.ok(readBytes < Buffer.byteLength(input), "early termination must not drain the file");
    } finally { await pipe.abort(reason); await running; await fs.destroy(); }
  });
}

for (const failure of ["read", "release", "stdout"] as const) {
  test(`sed preserves unrelated ${failure} failure`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/log", Buffer.from("INFO\n".repeat(30000)));
    const reason = new FsError("EIO", { message: `${failure} failed` });
    const release = fs.release.bind(fs);
    let releases = 0, stderr = "";
    fs.release = async (...args) => { releases++; await release(...args); if (failure === "release") throw reason; };
    if (failure === "read") fs.read = async () => { throw reason; };
    try {
      const result = await createSedCommand().execute({
        command: "sed", args: ["s/INFO/OK/g", "/log"], cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write() { if (failure === "stdout") throw reason; } },
        stderr: { async write(chunk) { stderr += Buffer.from(chunk).toString(); } },
      });
      assert.equal(result.exitCode, 4);
      assert.ok(stderr.includes(`${failure} failed`), stderr);
      assert.equal(releases, 1);
    } finally { await fs.destroy(); }
  });
}

test("natural file exhaustion unregisters cleanup before opening the next operand", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/log", Buffer.from("INFO\n"));
  const cleanups = new Set<() => void | Promise<void>>();
  let registrations = 0, retirements = 0, output = "";
  try {
    const result = await createSedCommand().execute({
      command: "sed", args: ["s/INFO/OK/g", ...Array<string>(32).fill("/log")], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(chunk) { output += Buffer.from(chunk).toString(); } },
      stderr: { async write() { assert.fail("unexpected diagnostic"); } },
      registerCleanup() { assert.fail("scoped cleanup must retain its unregister handle"); },
      ...{ registerScopeCleanup(cleanup: () => void | Promise<void>) {
        assert.equal(cleanups.size, 0, "only the active file retains a cleanup");
        registrations++;
        cleanups.add(cleanup);
        return () => { assert.ok(cleanups.delete(cleanup)); retirements++; };
      } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(output, "OK\n".repeat(32));
    assert.equal(registrations, 32);
    assert.equal(retirements, 32);
    assert.equal(cleanups.size, 0);
  } finally { await fs.destroy(); }
});

for (const mode of ["file", "stream"] as const) {
  test(`literal substitution drains cleanup when a pending ${mode} read is interrupted`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/log", Buffer.from("INFO\n".repeat(30000)));
    const controller = new AbortController();
    const reason = new Error("interrupted read");
    const release = fs.release.bind(fs), read = fs.read.bind(fs);
    let releases = 0;
    let closeStream!: () => void;
    const streamClosed = new Promise<void>(resolve => { closeStream = resolve; });
    const cleanups: (() => void | Promise<void>)[] = [];
    fs.release = async (...args) => { await setImmediate(); await release(...args); releases++; };
    fs.read = async (...args) => {
      controller.abort(reason);
      await setImmediate();
      return read(...args);
    };
    try {
      await assert.rejects(async () => createSedCommand().execute({
        command: "sed", args: ["s/INFO/OK/g", ...(mode === "file" ? ["/log"] : [])], cwd: "/", env: {}, fs,
        signal: controller.signal,
        stdin: { async *[Symbol.asyncIterator]() {
          try { controller.abort(reason); await setImmediate(); yield Buffer.from("INFO\n"); }
          finally { await setImmediate(); closeStream(); }
        } },
        stdout: { async write() { assert.fail("interrupted input must not produce output"); } },
        stderr: { async write() {} }, registerCleanup(cleanup) { cleanups.push(cleanup); },
      }), error => error === reason);
      await Promise.all(cleanups.map(cleanup => cleanup()));
      assert.equal(releases, mode === "file" ? 1 : 0);
      if (mode === "stream") await streamClosed;
    } finally { await fs.destroy(); }
  });
}
