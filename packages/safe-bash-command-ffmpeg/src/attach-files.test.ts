import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMkv } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";

const source = readFileSync(new URL("./fixtures/mp4-ast/h264-picture-types.mp4", import.meta.url));

async function run(extra: string[], output = "/out.mkv", limits = {}) {
  const volume = Volume.fromJSON({ "/a.txt": "Notes for track A\n", "/b.txt": "Notes for track B\n" });
  volume.writeFileSync("/in.mp4", source);
  const errors: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    args: ["-i", "/in.mp4", "-map", "0:v", "-c", "copy", ...extra, output],
    cwd: "/", env: {}, signal: new AbortController().signal,

    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
  } as never, volume);
  return { result, volume, error: Buffer.concat(errors).toString() };
}

it("adds two named Matroska attachments with distinct original payloads", async () => {
  const { result, volume, error } = await run([
    "-attach", "a.txt", "-metadata:s:t:0", "mimetype=text/plain",
    "-attach", "b.txt", "-metadata:s:t:1", "mimetype=text/plain"
  ]);
  assert.equal(result.exitCode, 0, error);
  const output = volume.readFileSync("/out.mkv") as Buffer;
  const doc = parseMkv(output);
  assert.equal(doc.tracks.length, 1);
  assert.deepEqual(doc.attachments.map(file => file.tags), [
    { filename: "a.txt", mimetype: "text/plain" }, { filename: "b.txt", mimetype: "text/plain" }
  ]);
  assert.deepEqual(doc.attachments.map(file => Buffer.from(file.data).toString()), ["Notes for track A\n", "Notes for track B\n"]);
  // FFmpeg n9.0.2-39-g7adfbe40dc-20261031 recognized both tags/payload lengths
  // and extracted each original attachment from this exact container.
  assert.equal(createHash("sha256").update(output).digest("hex"),
    "62548f58d981ab32ccb1d0c97fbedf4446c6163b3ab618a75862a2c69f28f50c");
});

it("applies filename overrides and absolute output stream metadata", async () => {
  const { result, volume, error } = await run(["-attach", "a.txt", "-metadata:s:1", "mimetype=text/plain", "-metadata:s:t", "filename=notes.txt"]);
  assert.equal(result.exitCode, 0, error);
  assert.deepEqual(parseMkv(volume.readFileSync("/out.mkv") as Buffer).attachments[0]!.tags, { filename: "notes.txt", mimetype: "text/plain" });
});

for (const [args, output] of [
  [["-attach", "missing.txt"], "/out.mkv"],
  [["-attach", "a.txt"], "/out.mkv"],
  [["-attach", "a.txt", "-metadata:s:t", "mimetype=text/plain"], "/out.mp4"]
] as const) {
  it(`rejects unavailable attachment or unsupported container: ${args.join(" ")} ${output}`, async () => {
    const { result, volume } = await run([...args], output);
    assert.notEqual(result.exitCode, 0);
    assert.equal(volume.existsSync(output), false);
  });
}

it("keeps attachments scoped to their output", async () => {
  const { result, volume, error } = await run(["-attach", "a.txt", "-metadata:s:t", "mimetype=text/plain", "/first.mkv", "-map", "0:v", "-c", "copy"]);
  assert.equal(result.exitCode, 0, error);
  assert.equal(parseMkv(volume.readFileSync("/first.mkv") as Buffer).attachments.length, 1);
  assert.equal(parseMkv(volume.readFileSync("/out.mkv") as Buffer).attachments.length, 0);
});

it("charges attachment bytes to the input budget", async () => {
  const { result, volume } = await run(["-attach", "a.txt", "-metadata:s:t", "mimetype=text/plain"], "/out.mkv", { maxInputBytes: source.length + 17 });
  assert.notEqual(result.exitCode, 0);
  assert.equal(volume.existsSync("/out.mkv"), false);
});
