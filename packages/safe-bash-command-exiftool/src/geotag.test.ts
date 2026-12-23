import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolArguments, createExiftoolCommand, editJpeg, type ResourceLimits } from "./index.js";
import { evalSyncExiftool } from "./command.js";
import recording from "./fixtures/geotag.json" with { type: "json" };

const input = new Uint8Array(Buffer.from(recording.input, "hex"));
const signal = new AbortController().signal;

// Independent TIFF directory readback, shared only with the recorded native bytes.
function gps(bytes: Uint8Array) {
  let start = 2;
  while (bytes[start + 1] !== 0xe1) start += 2 + new DataView(bytes.buffer, bytes.byteOffset + start + 2).getUint16(0);
  const view = new DataView(bytes.buffer, bytes.byteOffset + start + 10);
  const little = view.getUint8(0) === 73;
  const u16 = (offset: number) => view.getUint16(offset, little);
  const u32 = (offset: number) => view.getUint32(offset, little);
  const root = u32(4);
  let directory = 0;
  for (let i = 0; i < u16(root); i++) {
    const entry = root + 2 + i * 12;
    if (u16(entry) === 0x8825) directory = u32(entry + 8);
  }
  assert.ok(directory, "GPS directory exists");
  const values = new Map<number, string | number[]>();
  for (let i = 0; i < u16(directory); i++) {
    const entry = directory + 2 + i * 12, type = u16(entry + 2), count = u32(entry + 4);
    const width = type === 5 ? 8 : 1;
    const offset = count * width <= 4 ? entry + 8 : u32(entry + 8);
    const valuesAt = Array.from({ length: count }, (_, j) => type === 5 ? u32(offset + j * 8) / u32(offset + j * 8 + 4) : view.getUint8(offset + j));
    values.set(u16(entry), type === 2 ? String.fromCharCode(...valuesAt).split("\0")[0]! : valuesAt);
  }
  return values;
}

async function invoke(args: readonly string[], limits: Partial<ResourceLimits> = {}, track = recording.track) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/image.jpg", input);
    await writeFuseFile(fs, "/track.gpx", new TextEncoder().encode(track));
    let stdout = "", stderr = "";
    let failure: unknown;
    const result = await Promise.resolve(createExiftoolCommand({ limits }).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    })).catch(error => { failure = error; return { exitCode: 1 }; });
    const output = await readFuseFile(fs, "/image.jpg");
    let backup: Uint8Array | undefined;
    try { backup = await readFuseFile(fs, "/image.jpg_original"); } catch (error) { assert.equal((error as { code: string }).code, "ENOENT"); }
    return { code: result.exitCode, stdout, stderr, output, backup, failure };
  } finally { await fs.destroy(); }
}

for (const recorded of recording.cases) test(`GPX geotag matches native ${recorded.name}`, async () => {
  const result = await invoke(recorded.args);
  assert.equal(result.code, recorded.code, String(result.failure ?? result.stderr));
  assert.equal(result.stdout, recorded.stdout);
  assert.equal(result.stderr, recorded.stderr);
  assert.deepEqual(gps(result.output), gps(new Uint8Array(Buffer.from(recorded.output, "hex"))));
  assert.deepEqual(result.backup, input);
  const tail = input.subarray(22 + new DataView(input.buffer).getUint16(22));
  assert.deepEqual(result.output.slice(-tail.length), tail);
});

test("geotag resource rejection leaves image and backup untouched", async () => {
  for (const limits of [{ maxInputBytes: 1 }, { maxWork: 1000 }, { maxRetainedBytes: 1000 }, { maxDecodedBytes: 500 }, { maxOutputBytes: 1 }]) {
    const result = await invoke(recording.cases[0]!.args, limits);
    assert.equal(result.code, 1);
    assert.deepEqual(result.output, input);
    assert.equal(result.backup, undefined);
    assert.ok(String(result.failure ?? result.stderr).includes("budget exceeded"));
  }
});

test("geotag SDK shares CLI interpolation and sync execution defers before I/O", async () => {
  const { args } = createExiftoolArguments({ files: ["image.jpg"], geotag: "track.gpx", geotime: "2024:01:31 23:30:00Z" }, { signal });
  const result = await invoke(args);
  assert.equal(result.code, 0, String(result.failure ?? result.stderr));
  assert.deepEqual(gps(result.output), gps(new Uint8Array(Buffer.from(recording.cases[0]!.output, "hex"))));
  assert.equal(evalSyncExiftool(undefined, args, () => assert.fail("sync read"), () => assert.fail("sync write")), undefined);
});

test("GPS writes replace an existing directory and preserve other GPS fields in either byte order", () => {
  for (const bytes of [new Uint8Array(Buffer.from(recording.cases[0]!.output, "hex")), new Uint8Array([255,216,255,217])]) {
    const first = editJpeg(bytes, [{ name: "GPSLatitude", value: "10.5", operation: "set" }, { name: "GPSLongitude", value: "20.25", operation: "set" }], { signal });
    const second = editJpeg(first, [{ name: "GPSLatitude", value: "12.75", operation: "set" }], { signal });
    assert.deepEqual(gps(second).get(2), [12, 45, 0]);
    assert.deepEqual(gps(second).get(4), [20, 15, 0]);
    if (bytes.length > 4) assert.deepEqual(gps(second).get(6), [130]);
  }
});

test("GPX signed coordinates and elevation retain direction references", async () => {
  const track = recording.track.replaceAll('lat="', 'lat="-').replaceAll('lon="', 'lon="-').replaceAll("<ele>", "<ele>-");
  const result = await invoke(recording.cases[0]!.args, {}, track);
  assert.equal(result.code, 0, String(result.failure ?? result.stderr));
  const values = gps(result.output);
  assert.equal(values.get(1), "S");
  assert.equal(values.get(3), "W");
  assert.deepEqual(values.get(5), [1]);
  assert.deepEqual(values.get(2), [11, 0, 0]);
  assert.deepEqual(values.get(4), [22, 0, 0]);
  assert.deepEqual(values.get(6), [130]);
});

test("invalid GPX and unsupported times fail without publishing", async () => {
  for (const track of ["<gpx>", recording.track.replace('lat="10"', 'lat="NaN"'), recording.track.replace("23:31:00Z", "23:29:00Z"), recording.track.replace("</trkpt><trkpt", "</trkpt></trkseg><trkseg><trkpt")]) {
    const result = await invoke(recording.cases[0]!.args, {}, track);
    assert.equal(result.code, 1);
    assert.deepEqual(result.output, input);
    assert.equal(result.backup, undefined);
  }
  for (const time of ["2024:01:31 23:30:00", "2024:02:31 23:30:00Z", "2024:01:31 23:32:00Z"]) {
    const result = await invoke(["-geotag", "track.gpx", "-geotime=" + time, "image.jpg"]);
    assert.equal(result.code, 1);
    assert.deepEqual(result.output, input);
    assert.equal(result.backup, undefined);
  }
});
