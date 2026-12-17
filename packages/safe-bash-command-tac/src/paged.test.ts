import assert from "node:assert/strict";
import { test } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createTacCommand } from "./index.js";

for (const mode of ["stdin", "file", "regex", "utf8", "record"] as const) {
  test(`tac ${mode} does not require an input-sized allocation`, async t => {
    const body = mode === "record" ? "x".repeat(80_000) + "\n" : mode === "utf8" ? "é😀\n".repeat(12_000) : "x\n".repeat(40_000);
    const input = new TextEncoder().encode("first\n" + body + "last\n");
    const expected = new TextEncoder().encode("last\n" + body + "first\n");
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", input);
    delete fs.openSnapshot;
    const args = createCommandArguments(mode === "file" ? ["/input"] : (mode === "regex" || mode === "utf8") ? ["-r"] : []);
    const output: Uint8Array[] = [];
    let stderr = "";
    const NativeBytes = Uint8Array;
    t.mock.method(globalThis, "Uint8Array", new Proxy(NativeBytes, {
      construct(target, args) {
        if (typeof args[0] === "number" && args[0] > 65_536) throw new RangeError("contiguous allocation unavailable");
        return Reflect.construct(target, args);
      },
    }));
    const result = await createTacCommand().execute({
      command: "tac", args: args.args, argumentValues: args, cwd: "/", env: mode === "utf8" ? { LC_ALL: "C.UTF-8" } : {}, fs,
      stdin: (async function* () {
        for (let offset = 0; offset < input.length; offset += 4096) yield input.subarray(offset, offset + 4096);
      })(), signal: new AbortController().signal,
      stdout: { async write(bytes) { output.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    t.mock.restoreAll();
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.concat(output), Buffer.from(expected));
    assert.deepEqual(await readFuseFile(fs, "/input"), input);
  });
}

test("tac preserves small stdin without filesystem writes", async () => {
  const fs = createMemoryFuseFileSystem();
  fs.createAnonymous = async () => { throw new Error("small input must stay in memory"); };
  let stdout = "", stderr = "";
  const result = await createTacCommand().execute({
    command: "tac", args: [], cwd: "/", env: {}, fs, stdin: toByteSource("a\nb\n"),
    signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "b\na\n", stderr: "" });
});

for (const outcome of ["success", "utf8", "before", "input", "record", "output", "step", "pipe", "cancel", "write", "read"] as const) {
  test(`tac retires spilled input after ${outcome}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const stores = new Set<PagedStorage>();
    const allocate = PagedStorage.prototype.allocate;
    t.mock.method(PagedStorage.prototype, "allocate", function (this: PagedStorage, length: number) {
      stores.add(this);
      Reflect.set(this, "maxPages", 1);
      return allocate.call(this, length);
    });
    const opened = t.mock.fn(fs.createAnonymous!.bind(fs));
    fs.createAnonymous = opened;
    const released = t.mock.method(fs, "release");
    const controller = new AbortController();
    const reason = new Error("stop tac");
    const write = fs.write!.bind(fs), read = fs.read.bind(fs);
    fs.write = async (ino, handle, offset, bytes, options) => {
      if (outcome === "write") throw new FsError("ENOSPC");
      const count = await write(ino, handle, offset, bytes.subarray(0, 1024), options);
      if (outcome === "cancel") controller.abort(reason);
      return count;
    };
    const borrowed = new Uint8Array(509);
    fs.read = async (ino, handle, offset, size, options) => {
      if (outcome === "read") throw new FsError("EIO");
      const bytes = await read(ino, handle, offset, Math.min(size, borrowed.length), options);
      borrowed.set(bytes);
      return borrowed.subarray(0, bytes.length);
    };
    const body = "é😀".repeat(5600);
    const input = new TextEncoder().encode("first::" + body + "::last");
    const args = createCommandArguments([...(outcome === "utf8" ? ["-r"] : []), ...(outcome === "before" ? ["-b"] : []), "-s", "::"]);
    const limits = outcome === "input" ? { maxInputBytes: 20_000 } : outcome === "record" ? { maxRecordBytes: 10 }
      : outcome === "output" ? { maxOutputBytes: 10 } : outcome === "step" ? { maxSteps: 100 } : {};
    let stdout = "", stderr = "";
    const decoder = new TextDecoder();
    const running = createTacCommand({ limits }).execute({
      command: "tac", args: args.args, argumentValues: args, cwd: "/", env: { LC_ALL: "C.UTF-8" }, fs,
      stdin: (async function* () {
        // Also check borrowed stdin chunks: the producer overwrites this buffer.
        const chunk = new Uint8Array(4096);
        for (let offset = 0; offset < input.length; offset += chunk.length) {
          const size = Math.min(chunk.length, input.length - offset);
          chunk.set(input.subarray(offset, offset + size));
          yield chunk.subarray(0, size);
        }
      })(), signal: controller.signal,
      stdout: { async write(bytes) {
        if (outcome === "pipe") throw new FsError("EPIPE");
        stdout += decoder.decode(bytes, { stream: true });
      } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    if (outcome === "cancel") await assert.rejects(Promise.resolve(running), (error: unknown) => error === reason);
    else {
      const result = await running;
      stdout += decoder.decode();
      const success = ["success", "utf8", "before"].includes(outcome);
      assert.equal(result.exitCode, success ? 0 : outcome === "pipe" ? 141 : 1, stderr);
      if (success) {
        assert.equal(stdout, outcome === "before" ? "::last::" + body + "first" : "last" + body + "::first::");
        assert.equal(stderr, "");
      } else if (outcome === "pipe") assert.equal(stderr, "");
      else assert.match(stderr, outcome === "write" ? /ENOSPC/ : outcome === "read" ? /EIO/ : /limit exceeded/);
    }
    assert.equal(opened.mock.callCount(), 1);
    const scratch = await opened.mock.calls[0]!.result;
    assert.ok(scratch);
    assert.equal(released.mock.calls.filter(call => call.arguments[1] === scratch.fh).length, 1);
    for (const store of stores) assert.equal(Reflect.get(store, "pages").size, 0);
  });
}
