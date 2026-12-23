import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { readJpegApp } from "./jpeg-app.js";
import { Resources, ResourceLimitError } from "./resources.js";
import fixtures from "./fixtures/jpeg-ciff.json" with { type: "json" };

const signal = new AbortController().signal;

// JPEG inputs and outputs recorded with ExifTool 13.59, in both byte orders.
for (const [index, fixture] of fixtures.entries()) {
  for (const recorded of fixture.cases) {
    test(`CIFF byte order ${index}: ${recorded.args.join(" ")}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        const input = Buffer.from(fixture.files["frame.jpg"], "hex");
        await writeFuseFile(fs, "/frame.jpg", input);
        let stdout = "", stderr = "";
        const result = await createExiftoolCommand().execute({ command: "exiftool", args: recorded.args,
          fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, recorded.code);
        assert.equal(stderr, recorded.stderr);
        assert.equal(stdout, recorded.stdout);
        assert.deepEqual(await readFuseFile(fs, "/frame.jpg"), new Uint8Array(input));
      } finally { await fs.destroy(); }
    });
  }
}

test("CIFF selectors also work in synchronous execution", () => {
  const input = Buffer.from(fixtures[0]!.files["frame.jpg"], "hex");
  assert.equal(evalSyncExiftool(undefined, ["-s3", "-CIFF:OwnerName", "frame.jpg"], () => input), "Studio Blue\n");
});

const payload = Buffer.from(fixtures[0]!.files["frame.jpg"], "hex").subarray(24, 98);

for (const limit of ["maxWork", "maxRetainedBytes", "maxDecodedBytes"] as const) {
  test(`CIFF admits ${limit} before decoding OwnerName`, () => {
    assert.throws(() => readJpegApp([{ marker: 224, start: 20, payload }],
      new Resources({ signal, [limit]: limit === "maxWork" ? payload.length : 0 }),
      () => assert.fail("metadata before resource admission")), ResourceLimitError);
  });
}

test("CIFF checks cancellation inside the directory", () => {
  const controller = new AbortController(), reason = new Error("stop CIFF");
  let checks = 0;
  const resources = new Resources({ signal: controller.signal }, () => {
    if (++checks === 3) controller.abort(reason);
  });
  assert.throws(() => readJpegApp([{ marker: 224, start: 20, payload }], resources,
    () => assert.fail("metadata after cancellation")), error => error === reason);
});

for (const [name, offset, value] of [
  ["header", 2, 0xffffffff], ["directory offset", 70, 0xffffffff],
  ["value length", 62, 0xffffffff], ["value offset", 66, 0xffffffff],
] as const) {
  test(`CIFF rejects an out-of-bounds ${name}`, () => {
    const bytes = Buffer.from(payload);
    bytes.writeUInt32BE(value, offset);
    assert.throws(() => readJpegApp([{ marker: 224, start: 20, payload: bytes }], new Resources({ signal }),
      () => assert.fail("metadata from invalid CIFF")), { message: "Invalid CIFF " + (name === "header" ? "header" : name === "directory offset" ? "directory" : "value") });
  });
}

test("CIFF requires APP0 and the HEAPJPGM signature", () => {
  for (const [marker, bytes] of [[225, payload], [224, Buffer.from(payload).fill(0, 6, 14)]] as const) {
    readJpegApp([{ marker, start: 20, payload: bytes }], new Resources({ signal }), () => assert.fail("not a CIFF APP0"));
  }
});

test("CIFF reads inline owner names and nested directories without recursion", () => {
  const inline = Buffer.from(payload);
  inline.writeUInt16BE(0x4810, 60);
  inline.set(Buffer.from("Blue\0xxx"), 62);
  const nested = Buffer.concat([payload, Buffer.alloc(16)]);
  nested.writeUInt16BE(1, 74);
  nested.writeUInt16BE(0x300a, 76);
  nested.writeUInt32BE(payload.length - 26, 78);
  nested.writeUInt32BE(0, 82);
  nested.writeUInt32BE(48, 86);
  for (const [bytes, expected, offset] of [[inline, "Blue", 86], [nested, "Studio Blue", 50]] as const) {
    const values: unknown[] = [];
    readJpegApp([{ marker: 224, start: 20, payload: bytes }], new Resources({ signal }),
      (name, value, group, position) => values.push({ name, value, group, position }));
    assert.deepEqual(values, [{ name: "OwnerName", value: expected, group: "CIFF", position: offset }]);
  }
  // A subdirectory referencing its own block must not loop or grow the stack.
  nested.writeUInt32BE(nested.length - 26, 78);
  assert.throws(() => readJpegApp([{ marker: 224, start: 20, payload: nested }], new Resources({ signal }),
    () => assert.fail("cyclic directory")), { message: "Invalid CIFF directory" });
});

test("CIFF reads skip JPEG scan data and admit output before writing", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const original = Buffer.from(fixtures[0]!.files["frame.jpg"], "hex");
    const sos = original.indexOf(Buffer.from([255, 218]));
    const scanEnd = sos + 2 + original.readUInt16BE(sos + 2);
    const input = Buffer.concat([original.subarray(0, scanEnd), Buffer.alloc(1024 * 1024, 1), Buffer.from([255, 217])]);
    await writeFuseFile(fs, "/frame.jpg", input);
    const read = t.mock.method(fs, "read");
    for (const maxOutputBytes of [4096, 1]) {
      let stdout = "";
      const invocation = createExiftoolCommand({ limits: { maxOutputBytes, maxRetainedBytes: 256 * 1024, maxWork: 256 * 1024 } }).execute({
        command: "exiftool", args: ["-j", "-OwnerName", "frame.jpg"], fs, cwd: "/", env: {}, signal,
        stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      });
      if (maxOutputBytes === 1) {
        await assert.rejects(async () => await invocation, { name: "RangeError", message: "Scalar output bytes exceeded" });
        assert.equal(stdout, "");
      } else {
        assert.equal((await invocation).exitCode, 0);
        assert.equal(stdout, fixtures[0]!.cases[0]!.stdout);
      }
    }
    for (const call of read.mock.calls) {
      const offset = Number(call.arguments[2]), size = call.arguments[3];
      assert.ok(offset + size <= scanEnd || offset >= input.length - 2, "must not read entropy bytes");
    }
  } finally { await fs.destroy(); }
});
