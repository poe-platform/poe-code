import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { ByteSource } from "safe-bash-contracts/io";
import { createXanCommand, type XanLimits } from "./index.js";

const encoder = new TextEncoder();
const data = "value\na.b\naxb\n1\na1\npath\\dir\nplain\n";
function input(text: string, width = 65536): ByteSource {
  return { async *[Symbol.asyncIterator]() {
    const bytes = encoder.encode(text);
    for (let offset = 0; offset < bytes.length; offset += width) yield bytes.subarray(offset, offset + width);
  } };
}
async function run(args: string[], stdin: ByteSource, limits: Partial<XanLimits> = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    await writeFuseFile(fs, "/data.csv", encoder.encode(data));
    await writeFuseFile(fs, "/script.xan", encoder.encode("select value | count\n"));
    const result = await createXanCommand({ limits }).execute({
      command: "xan", args, fs, cwd: "/", env: {}, signal, stdin,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/data.csv")), data);
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

// Recorded xan 0.61.0 outputs, including LF and CRLF script text.
for (const width of [1, 7, 65536]) {
  for (const [script, stdout] of [
    ["select value | count", "6\n"],
    ["search -s value plain | count\n", "1\n"],
    ["select value |\r\ncount", "6\n"],
  ] as const) test(`stdin pipeline ${JSON.stringify(script)} in ${width}-byte chunks`, async () => {
    assert.deepEqual(await run(["run", "-f", "-", "data.csv"], input(script, width)), { exitCode: 0, stdout, stderr: "" });
  });
  test(`file and inline pipelines preserve CSV stdin in ${width}-byte chunks`, async () => {
    for (const args of [["run", "-f", "script.xan"], ["run", "select value | count"]]) {
      assert.deepEqual(await run(args, input(data, width)), { exitCode: 0, stdout: "6\n", stderr: "" });
      assert.deepEqual(await run([...args, "data.csv"], input("", width)), { exitCode: 0, stdout: "6\n", stderr: "" });
    }
  });
}

test("stdin scripts can name their CSV input inside the first stage", async () => {
  assert.deepEqual(await run(["run", "--file", "-"], input("select value data.csv | count\n")), { exitCode: 0, stdout: "6\n", stderr: "" });
});

test("consumed script stdin is not reopened as CSV", async () => {
  let opened = 0;
  const stdin = { [Symbol.asyncIterator]() { opened++; return input("count\n")[Symbol.asyncIterator](); } };
  assert.deepEqual(await run(["run", "-f", "-"], stdin), { exitCode: 0, stdout: "0\n", stderr: "" });
  assert.equal(opened, 1);
});

test("explicit stdin for both script and data fails before reading", async () => {
  const stdin = { [Symbol.asyncIterator](): AsyncIterator<Uint8Array> { throw new Error("must not read stdin"); } };
  assert.deepEqual(await run(["run", "-f", "-", "-"], stdin), {
    exitCode: 1, stdout: "", stderr: "cannot take both -f/--file & <input> from stdin!\n",
  });
});

for (const limit of ["maxInputBytes", "maxSelectorBytes", "maxChunkBytes", "maxChunks", "maxRetainedBytes", "maxWork"] as const) {
  test(`stdin scripts respect ${limit} without closing borrowed stdin`, async () => {
    let read = 0, closed = false;
    const stdin = (async function* () {
      try { for (let i = 0; i < 2000; i++) { read++; yield encoder.encode("count\n"); } }
      finally { closed = true; }
    })();
    try {
      const result = await run(["run", "-f", "-", "data.csv"], stdin, { [limit]: limit === "maxRetainedBytes" ? 512 : limit === "maxChunkBytes" ? 4 : 64 });
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      if (limit !== "maxWork" && limit !== "maxRetainedBytes") assert.match(result.stderr, new RegExp(limit));
      assert.ok(read > 0 && read < 2000);
      assert.equal(closed, false);
    } finally { await stdin.return(); }
  });
}

test("pending script reads preserve cancellation and borrowed stdin ownership", async () => {
  const controller = new AbortController(), reason = new Error("cancel script read");
  let closed = false;
  const stdin = { [Symbol.asyncIterator]() { return {
    next: () => { queueMicrotask(() => controller.abort(reason)); return new Promise<IteratorResult<Uint8Array>>(() => {}); },
    return: async () => { closed = true; return { done: true as const, value: undefined }; },
  }; } };
  await assert.rejects(run(["run", "-f", "-", "data.csv"], stdin, {}, controller.signal), error => error === reason);
  assert.equal(closed, false);
});

test("script input failures preserve the original reason", async () => {
  const reason = new Error("script source failed");
  const stdin = { async *[Symbol.asyncIterator]() { yield encoder.encode("count"); throw reason; } };
  await assert.rejects(run(["run", "-f", "-", "data.csv"], stdin), error => error === reason);
});
