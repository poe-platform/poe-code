import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { readJpegApp } from "./jpeg-app.js";
import { Resources, ResourceLimitError } from "./resources.js";
import cases from "./fixtures/jpeg-rmeta.json" with { type: "json" };

const signal = new AbortController().signal;

// JPEG inputs and exact outputs recorded with ExifTool 13.59.
for (const recorded of cases) {
  test(`Ricoh RMETA ${recorded.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const input = Buffer.from(recorded.files["frame.jpg"], "hex");
      await writeFuseFile(fs, "/frame.jpg", input);
      let stdout = "", stderr = "";
      const result = await createExiftoolCommand().execute({ command: "exiftool", args: recorded.args,
        fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString("hex"); } },
        stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString("hex"); } },
      });
      assert.equal(result.exitCode, recorded.exitCode);
      assert.equal(stderr, Buffer.from(recorded.stderr).toString("hex"));
      assert.equal(stdout, Buffer.from(recorded.stdout).toString("hex"));
      assert.deepEqual(await readFuseFile(fs, "/frame.jpg"), new Uint8Array(input));
    } finally { await fs.destroy(); }
  });
}

test("synchronous RMETA selection preserves raw values and input bytes", () => {
  const input = Buffer.from(cases[0]!.files["frame.jpg"], "hex"), original = Buffer.from(input);
  assert.equal(evalSyncExiftool(input, ["-s3", "-RMETA:Condition", "-"]), "Good\n");
  assert.equal(evalSyncExiftool(input, ["-s3", "-RMETA:Condition#", "-"]), "1\n");
  assert.deepEqual(input, original);
});

const payload = Buffer.from(cases[0]!.files["frame.jpg"], "hex").subarray(24, 79);

for (const limit of ["maxWork", "maxRetainedBytes", "maxDecodedBytes"] as const) {
  test(`RMETA admits ${limit} before delivering metadata`, () => {
    assert.throws(() => readJpegApp([{ marker: 229, start: 20, payload }],
      new Resources({ signal, [limit]: limit === "maxWork" ? payload.length : 0 }),
      () => assert.fail("no tags before admission")), ResourceLimitError);
  });
}

test("RMETA checks cancellation during section traversal", () => {
  const controller = new AbortController();
  const reason = new Error("cancel RMETA");
  let checks = 0;
  const resources = new Resources({ signal: controller.signal }, () => {
    if (++checks === 5) controller.abort(reason);
  });
  assert.throws(() => readJpegApp([{ marker: 229, start: 20, payload }], resources,
    () => assert.fail("no tags after cancellation")), error => error === reason);
});

test("RMETA validates section bounds before exposing Condition", () => {
  for (const [offset, value] of [[14, 65535], [16, 101], [28, 1], [42, 65535], [51, 3]] as const) {
    const corrupt = Buffer.from(payload);
    corrupt.writeUInt16BE(value, offset);
    assert.throws(() => readJpegApp([{ marker: 229, start: 20, payload: corrupt }], new Resources({ signal }),
      () => assert.fail("no partial tags")), /RMETA/);
  }
  for (const length of [8, 25, 54]) {
    assert.throws(() => readJpegApp([{ marker: 229, start: 20, payload: payload.subarray(0, length) }],
      new Resources({ signal }), () => assert.fail("no partial tags")), /RMETA/);
  }
});

test("RMETA ignores other APP markers and continuation records", () => {
  const continuation = Buffer.from(payload);
  continuation.writeUInt16BE(1, 10);
  for (const [marker, bytes] of [[228, payload], [229, continuation], [229, Buffer.from("OTHER")]] as const) {
    readJpegApp([{ marker, start: 20, payload: bytes }], new Resources({ signal }), () => assert.fail("no Condition"));
  }
});

test("RMETA output limits preserve the JPEG and release retained memory", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = Buffer.from(cases[0]!.files["frame.jpg"], "hex");
    await writeFuseFile(fs, "/frame.jpg", input);
    let live = 0, peak = 0, writes = 0;
    await assert.rejects(async () => await createExiftoolCommand({ limits: { maxOutputBytes: 1 } }).execute({ command: "exiftool",
      args: ["-j", "-Condition", "frame.jpg"], fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
      memoryBudget: { reserve(bytes) { live += bytes; peak = Math.max(peak, live); return () => { live -= bytes; }; } },
      stdout: { async write() { writes++; } }, stderr: { async write() { writes++; } },
    }), /output.*exceeded/i);
    assert.equal(writes, 0);
    assert.ok(peak > 0);
    assert.equal(live, 0);
    assert.deepEqual(await readFuseFile(fs, "/frame.jpg"), new Uint8Array(input));
  } finally { await fs.destroy(); }
});
