import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import reference from "./fixtures/list-groups.json" with { type: "json" };

async function invoke(args: readonly string[], options?: ExiftoolCommandOptions, signal = new AbortController().signal, write?: (bytes: Uint8Array) => Promise<void>) {
  const fs = new Proxy(createMemoryFuseFileSystem(), { get() { assert.fail("Listing groups must not access the filesystem"); } });
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal,
    stdin: { [Symbol.asyncIterator]() { assert.fail("Listing groups must not consume stdin"); } },
    stdout: { async write(bytes) { await write?.(bytes); stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

for (const [family, recorded] of reference.cases.entries()) {
  test(`family ${family} matches the recorded listing without an image operand`, async () => {
    assert.deepEqual(recorded.files, {});
    const result = await invoke(recorded.args, { limits: { maxInputBytes: 0, maxFiles: 0 } });
    assert.deepEqual(result, { exitCode: recorded.exitCode, stdout: recorded.stdout, stderr: recorded.stderr });
    assert.ok(result.stdout.split(/\s+/).includes(family === 0 ? "EXIF" : "IFD0"));
    assert.equal(evalSyncExiftool(undefined, recorded.args, () => assert.fail("Unexpected synchronous read")), result.stdout);
    assert.deepEqual(await invoke([recorded.args[0]!.toUpperCase(), "missing.jpg", "-"]), result);
  });

  test(`family ${family} preserves exact output limits and admits before writing`, async () => {
    const bytes = Buffer.byteLength(recorded.stdout);
    assert.equal((await invoke(recorded.args, { limits: { maxOutputBytes: bytes } })).stdout, recorded.stdout);
    await assert.rejects(invoke(recorded.args, { limits: { maxOutputBytes: bytes - 1 } }), /output budget exceeded/);
    for (const limits of [{ maxWork: 0 }, { maxDecodedBytes: 0 }, { maxRetainedBytes: 0 }, { maxOutputBytes: 0 }]) {
      await assert.rejects(invoke(recorded.args, { limits }, undefined, async () => assert.fail("Output before admission")), /budget exceeded/);
    }
    for (const limits of [{ maxWork: 200 }, { maxRetainedBytes: 400 }]) {
      await assert.rejects(invoke(recorded.args, { limits }), /budget exceeded/);
    }
    assert.equal((await invoke(recorded.args, { limits: { maxArguments: 0 } })).exitCode, 1);
  });
}

test("group family selection and SDK agree with CLI", async () => {
  for (const family of [0, 1] as const) {
    const { args } = createExiftoolArguments({ files: [], listGroups: family }, { signal: new AbortController().signal });
    assert.equal((await invoke(args)).stdout, reference.cases[family]!.stdout);
  }
  assert.equal((await invoke(["-listg0"])).stdout, reference.cases[0]!.stdout);
  assert.equal((await invoke(["-listg1", "-listg"])).stdout, reference.cases[0]!.stdout);
  assert.throws(() => createExiftoolArguments({ files: [], listGroups: 2 as 0 }, { signal: new AbortController().signal }), /Unsupported ExifTool group family/);
});

test("group listing rejects writes and unsupported families before filesystem access", async () => {
  for (const args of [["-listg2"], ["-listg10"], ["-listg", "-Title=changed"], ["-listg1", "-o", "out.jpg"], ["-listg", "-w", "txt"], ["-listg", "-W", "%f.txt"]]) {
    assert.equal((await invoke(args)).exitCode, 1);
  }
});

test("group listing honors cancellation and output backpressure", async () => {
  const reason = new Error("cancel listing");
  await assert.rejects(invoke(["-listg1"], undefined, AbortSignal.abort(reason)), error => error === reason);
  const controller = new AbortController();
  let release!: () => void, entered!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const firstWrite = new Promise<void>(resolve => { entered = resolve; });
  let writes = 0;
  const pending = invoke(["-listg1"], undefined, controller.signal, async () => {
    if (++writes === 1) { entered(); await blocked; }
    if (writes === 2) controller.abort(reason);
  });
  await Promise.race([firstWrite, pending]);
  assert.equal(writes, 1);
  release();
  await assert.rejects(pending, error => error === reason);
  assert.equal(writes, 2);
});
