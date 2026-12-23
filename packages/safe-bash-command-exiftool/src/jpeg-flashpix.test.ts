import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { readFlashPix } from "./jpeg-flashpix.js";
import { inspectJpeg, segments } from "./jpeg.js";
import { Resources, ResourceLimitError } from "./resources.js";
import fixture from "./fixtures/jpeg-flashpix.json" with { type: "json" };

const signal = new AbortController().signal;

// Qualified JPEG bytes and output recorded with ExifTool 13.59.
for (const recorded of fixture.cases) {
  test(`FlashPix ${recorded.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const name = recorded.args.at(-1)!;
    const input = Buffer.from(fixture.files[name as keyof typeof fixture.files], "hex");
    try {
      await writeFuseFile(fs, "/" + name, input);
      let stdout = "", stderr = "";
      const result = await createExiftoolCommand().execute({ command: "exiftool", args: recorded.args,
        fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, recorded.exitCode);
      assert.equal(stderr, recorded.stderr);
      assert.equal(stdout, recorded.stdout);
      assert.deepEqual(await readFuseFile(fs, "/" + name), new Uint8Array(input));
    } finally { await fs.destroy(); }
  });
}

const single = Buffer.from(fixture.files["single.jpg"], "hex");
const split = Buffer.from(fixture.files["split.jpg"], "hex");
const parts = segments(split, new Resources({ signal })).filter(part => part.marker === 226);

test("FlashPix sync selection and physical offsets survive split streams", () => {
  assert.equal(evalSyncExiftool(split, ["-s3", "-FlashPix:Title", "-"]), "Blue chart\n");
  const title = inspectJpeg(split, { signal }).tags.find(tag => tag.name === "Title")!;
  assert.equal(split.readUInt32LE(title.offset), 30);
  assert.equal(split.subarray(title.offset + 8, title.offset + 18).toString(), "Blue chart");
});

test("FlashPix accepts overlapping continuation bytes without duplicating properties", () => {
  const whole = segments(single, new Resources({ signal })).filter(part => part.marker === 226);
  const continuation = Buffer.from(whole[1]!.payload.subarray(0, 13));
  continuation.writeUInt32BE(30, 9);
  const payload = Buffer.concat([continuation, whole[1]!.payload.subarray(43)]);
  const tags: string[] = [];
  readFlashPix([parts[0]!, parts[1]!, { marker: 226, start: 200, payload }], new Resources({ signal }),
    (name, value) => tags.push(name + "=" + value));
  assert.deepEqual(tags, ["CodePage=1252", "Title=Blue chart", "Author=Jo", "Comments=Local fixture", "Pages=3"]);
});

test("FlashPix rejects truncated directories, gapped streams and invalid property bounds", () => {
  const whole = segments(single, new Resources({ signal })).filter(part => part.marker === 226);
  for (const [part, offset, value, little] of [
    [0, 9, 0xffffffff, false], // storage entry lacks its class ID
    [1, 9, 1, false], // gap before the first stream byte
    [1, 13 + 24, 0xffffffff, true], // section count
    [1, 13 + 44, 0xffffffff, true], // section offset
    [1, 13 + 48, 0xffffffff, true], // section length
    [1, 13 + 52, 0xffffffff, true], // property count
    [1, 13 + 60, 0xffffffff, true], // property offset
    [1, 13 + 108, 0xffffffff, true], // string length
  ] as const) {
    const corrupt = whole.map(p => ({ ...p, payload: Buffer.from(p.payload) }));
    new DataView(corrupt[part]!.payload.buffer, corrupt[part]!.payload.byteOffset, corrupt[part]!.payload.length).setUint32(offset, value, little);
    assert.throws(() => readFlashPix(corrupt, new Resources({ signal }), () => {}), /FPXR/);
  }
  assert.throws(() => readFlashPix(parts.slice(0, 2), new Resources({ signal }), () => {}), /Truncated FPXR/);
  assert.throws(() => readFlashPix([parts[0]!, parts[2]!], new Resources({ signal }), () => {}), /FPXR stream offset/);
  for (const length of [7, 14, 55]) {
    assert.throws(() => readFlashPix([{ ...parts[0]!, payload: parts[0]!.payload.subarray(0, length) }],
      new Resources({ signal }), () => {}), /FPXR/);
  }
});

test("FlashPix rejects oversized declarations without allocating the declared stream", () => {
  const payload = Buffer.from(parts[0]!.payload);
  payload.writeUInt32BE(0xfffffffe, 9);
  let reserved = 0;
  const resources = new Resources({ signal }, undefined, { reserve(bytes) { reserved += bytes; return () => {}; } });
  assert.throws(() => readFlashPix([{ ...parts[0]!, payload }, ...parts.slice(1)], resources, () => {}), /Truncated FPXR/);
  assert.ok(reserved < 2048);
  resources.close();
});

for (const limit of ["maxWork", "maxDecodedBytes", "maxRetainedBytes"] as const) {
  test(`FlashPix admits ${limit} before delivering metadata`, () => {
    const measured = new Resources({ signal });
    let firstUsage = 0;
    const kind = { maxWork: "work", maxDecodedBytes: "decoded", maxRetainedBytes: "retained" } as const;
    readFlashPix(parts, measured, () => { firstUsage ||= measured.usage[kind[limit]]; });
    for (const cap of [0, firstUsage - 1]) {
      assert.throws(() => readFlashPix(parts, new Resources({ signal, [limit]: cap }),
        () => assert.fail("no tags before admission")), ResourceLimitError);
    }
  });
}

test("FlashPix observes cancellation during contents, reassembly and property traversal", () => {
  let checks = 0;
  readFlashPix(parts, new Resources({ signal }, () => { checks++; }), () => {});
  for (const stop of [1, 10, 35, checks - 2]) {
    const controller = new AbortController(), reason = new Error("cancel FlashPix");
    let count = 0;
    assert.throws(() => readFlashPix(parts, new Resources({ signal: controller.signal }, () => {
      if (++count === stop) controller.abort(reason);
    }), () => assert.ok(!controller.signal.aborted)), error => error === reason);
  }
});

test("FlashPix output failure releases retained memory and preserves the JPEG", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/split.jpg", split);
    let live = 0, peak = 0, writes = 0;
    await assert.rejects(async () => await createExiftoolCommand({ limits: { maxOutputBytes: 1 } }).execute({ command: "exiftool",
      args: ["-j", "-Title", "split.jpg"], fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
      memoryBudget: { reserve(bytes) { live += bytes; peak = Math.max(peak, live); return () => { live -= bytes; }; } },
      stdout: { async write() { writes++; } }, stderr: { async write() { writes++; } },
    }), /output.*exceeded/i);
    assert.equal(writes, 0);
    assert.ok(peak > 0);
    assert.equal(live, 0);
    assert.deepEqual(await readFuseFile(fs, "/split.jpg"), new Uint8Array(split));
  } finally { await fs.destroy(); }
});
