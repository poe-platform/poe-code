import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { readCanonVrd } from "./canon-vrd.js";
import { Resources, ResourceLimitError } from "./resources.js";
import cases from "./fixtures/canon-vrd.json" with { type: "json" };

const signal = new AbortController().signal;

// Compact JPEG inputs and exact outputs recorded with ExifTool 13.59.
for (const recorded of cases) {
  test(`Canon VRD and APP1 XMP ${recorded.name}`, async () => {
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

test("synchronous Canon VRD title selection preserves JPEG bytes", () => {
  const input = Buffer.from(cases[0]!.files["frame.jpg"], "hex"), original = Buffer.from(input);
  assert.equal(evalSyncExiftool(input, ["-s3", "-Title", "-"]), "Lake\n");
  assert.deepEqual(input, original);
});

const jpeg = Buffer.from(cases[0]!.files["frame.jpg"], "hex");
const trailerStart = jpeg.indexOf("CANON OPTIONAL DATA\0");
const trailer = jpeg.subarray(trailerStart);

for (const limit of ["maxWork", "maxRetainedBytes", "maxDecodedBytes"] as const) {
  test(`Canon VRD admits ${limit} before decoding XMP`, () => {
    assert.throws(() => readCanonVrd(trailer, 0,
      new Resources({ signal, [limit]: limit === "maxWork" ? 100 : 0 }),
      () => assert.fail("no tags before admission")), ResourceLimitError);
  });
}

test("Canon VRD checks cancellation between blocks", () => {
  const controller = new AbortController(), reason = new Error("cancel Canon VRD");
  let checks = 0;
  const resources = new Resources({ signal: controller.signal }, () => {
    if (++checks === 3) controller.abort(reason);
  });
  assert.throws(() => readCanonVrd(trailer, 0, resources,
    () => assert.fail("no tags after cancellation")), error => error === reason);
});

test("Canon VRD validates trailer and block bounds", () => {
  for (const offset of [trailer.length - 44, 32]) {
    const corrupt = Buffer.from(trailer);
    corrupt.writeUInt32BE(0xffffffff, offset);
    assert.throws(() => readCanonVrd(corrupt, 0, new Resources({ signal }),
      () => assert.fail("no tags from an invalid block")), /CanonVRD/);
  }
  const corrupt = Buffer.from(trailer);
  corrupt[0] = 0;
  assert.throws(() => readCanonVrd(corrupt, 0, new Resources({ signal }),
    () => assert.fail("no tags from an invalid header")), /CanonVRD header/);
  assert.throws(() => readCanonVrd(jpeg, trailerStart + 1, new Resources({ signal }),
    () => assert.fail("the trailer cannot overlap image data")), /CanonVRD trailer length/);
  const truncated = Buffer.concat([trailer.subarray(0, 32), trailer.subarray(-64)]);
  truncated.writeUInt32BE(4, truncated.length - 44);
  assert.throws(() => readCanonVrd(truncated, 0, new Resources({ signal }),
    () => assert.fail("no tags from a truncated block header")), /CanonVRD block/);
});

test("Canon VRD skips proprietary blocks and unrelated trailers", () => {
  const proprietary = Buffer.from(trailer);
  proprietary.writeUInt32BE(0xffff00f4, 28);
  readCanonVrd(proprietary, 0, new Resources({ signal }), (name) => assert.equal(name, "CanonVRD", "edit instructions stay opaque"));
  const unrelated = Buffer.from(trailer);
  unrelated[unrelated.length - 64] = 0;
  readCanonVrd(unrelated, 0, new Resources({ signal }), () => assert.fail("not a Canon VRD trailer"));
  readCanonVrd(trailer.subarray(-64), 0, new Resources({ signal }), () => assert.fail("not a complete trailer"));
  // A zero-length unknown block must advance to the following XMP block.
  const withUnknown = Buffer.concat([trailer.subarray(0, 28), Buffer.from([0xff, 0xff, 0, 0xf4, 0, 0, 0, 0]), trailer.subarray(28)]);
  withUnknown.writeUInt32BE(withUnknown.length - 92, 24);
  withUnknown.writeUInt32BE(withUnknown.length - 92, withUnknown.length - 44);
  const titles: string[] = [];
  readCanonVrd(withUnknown, 0, new Resources({ signal }), (name, value) => { if (name === "Title") titles.push(value); });
  assert.deepEqual(titles, ["Lake"]);
});

test("Canon VRD exposes the byte-exact XMP packet", () => {
  const packet = trailer.subarray(36, trailer.length - 64);
  readCanonVrd(trailer, 0, new Resources({ signal }), (name, _value, _group, _offset, details) => {
    if (name === "XMP") assert.deepEqual(details?.raw, packet);
  });
});

test("Canon VRD output limits preserve the JPEG and release retained memory", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/frame.jpg", jpeg);
    let live = 0, peak = 0, writes = 0;
    await assert.rejects(async () => createExiftoolCommand({ limits: { maxOutputBytes: 1 } }).execute({ command: "exiftool",
      args: ["-j", "-Title", "frame.jpg"], fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
      memoryBudget: { reserve(bytes) { live += bytes; peak = Math.max(peak, live); return () => { live -= bytes; }; } },
      stdout: { async write() { writes++; } }, stderr: { async write() { writes++; } },
    }), /output.*exceeded/i);
    assert.equal(writes, 0);
    assert.ok(peak > 0);
    assert.equal(live, 0);
    assert.deepEqual(await readFuseFile(fs, "/frame.jpg"), new Uint8Array(jpeg));
  } finally { await fs.destroy(); }
});
