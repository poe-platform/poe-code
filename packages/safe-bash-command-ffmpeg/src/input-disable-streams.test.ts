import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { allMediaAsts, wavAst, type MediaTrack } from "@poe-code/mp4-ast";
import { encodeWav } from "@poe-code/audio-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

const samples = [100, -200, 300, -400, 500, -600, 700, -800];
const first = Buffer.from(encodeWav({ sampleRate: 8000, channels: [Float64Array.from(samples, value => value / 32768)] }));
const second = Buffer.from(encodeWav({ sampleRate: 8000, channels: [Float64Array.from(samples, value => -value / 32768)] }));
const expected = Buffer.alloc(samples.length * 2);
samples.forEach((value, index) => expected.writeInt16LE(-value, index * 2));

async function run(args: string[], options: Parameters<typeof createFfmpegCommand>[0] = {}, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/first.wav": first, "/second.wav": second, "/second.pcm": expected, "/out.pcm": "unchanged" });
  const reads: string[] = [];
  const writes: string[] = [];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    args: ["-v", "error", "-y", ...args], cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
  } as never, volume, memory => observeFiles(memory, {
    read(path, bytes) { reads.push(path); return bytes; },
    create(path) { writes.push(path); },
  }));
  return { ...result, volume, stderr, reads, writes };
}

for (const map of [[], ["-map", "1:a"], ["-map", "0:a?", "-map", "1:a"]]) {
  it(`scopes input -an and resets before the second input (${map.join(" ") || "automatic"})`, async () => {
    const result = await run(["-an", "-i", "/first.wav", "-i", "/second.wav", ...map, "-f", "s16le", "/out.pcm"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.volume.readFileSync("/out.pcm"), expected);
    assert.deepEqual([...new Set(result.reads)], ["/first.wav", "/second.wav"]);
    assert.deepEqual(result.writes, ["/out.pcm"]);
  });
}

it("rejects mapping an input-disabled audio track before changing the destination", async () => {
  const result = await run(["-an", "-i", "/first.wav", "-i", "/second.wav", "-map", "0:a", "-f", "s16le", "/out.pcm"]);
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /matches no streams|disabled/);
  assert.deepEqual(result.writes, []);
  assert.equal(result.volume.readFileSync("/out.pcm", "utf8"), "unchanged");
});

it("keeps output -an scoped to the first output", async () => {
  const result = await run(["-i", "/second.wav", "-f", "lavfi", "-i", "color=c=red:s=2x2:r=1:d=1", "-an", "-c", "copy", "-f", "null", "/dev/null", "-map", "0:a", "-f", "s16le", "/out.pcm"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.volume.readFileSync("/out.pcm"), expected);
});

it("scopes input -an in the synchronous evaluator", () => {
  const files = new Map<string, Uint8Array>([["/first.wav", first], ["/second.wav", second]]);
  const result = evalSyncFfmpeg(["-an", "-i", "/first.wav", "-i", "/second.wav", "-f", "s16le", "/out.pcm"], undefined,
    path => files.get(path), (path, bytes) => { files.set(path, bytes); return true; });
  assert.equal(result, "");
  assert.deepEqual(Buffer.from(files.get("/out.pcm")!), expected);
});

for (const [flag, type, selector] of [
  ["-vn", "video", "v"], ["-sn", "subtitle", "s"], ["-dn", "data", "d"],
] as const) {
  for (const map of [`0:${selector}`, `1:${selector}`, "0:1"]) {
    it(`scopes ${flag} to its input and preserves stream ordinals for ${map}`, async () => {
      const wav = wavAst();
      const result = await run([flag, "-i", "/first.wav", "-i", "/second.wav", "-map", map, "-c", "copy", "-f", "null", "/dev/null"], {
        asts: [{ ...wav, parse(bytes, options) {
          const doc = wav.parse(bytes, options);
          const track: MediaTrack = { ...doc.tracks[0]!, id: 2, type,
            decodedAudio: undefined, width: 1, height: 1 };
          return { ...doc, tracks: [track, ...doc.tracks] };
        } }, ...allMediaAsts().filter(ast => ast.id !== wav.id)],
      });
      if (map.startsWith("0:") && map !== "0:1") {
        assert.equal(result.exitCode, 234, result.stderr);
        assert.match(result.stderr, /matches no streams/);
      } else assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.writes, []);
    });
  }
}

it("rejects output -an when it leaves an audio-only output empty", async () => {
  const result = await run(["-i", "/second.wav", "-an", "-f", "s16le", "/out.pcm"]);
  assert.equal(result.exitCode, 234, result.stderr);
  assert.match(result.stderr, /does not contain any stream/);
  assert.deepEqual(result.writes, []);
});

it("rejects invalid options before input reads or output mutation", async () => {
  const result = await run(["-an", "-i", "/first.wav", "-i", "/second.wav", "-frames:a", "invalid", "-f", "s16le", "/out.pcm"]);
  assert.notEqual(result.exitCode, 0);
  assert.deepEqual(result.reads, []);
  assert.deepEqual(result.writes, []);
});

for (const limits of [
  { maxInputBytes: 1 }, { maxOutputBytes: 1 }, { maxMemoryBytes: 1 },
]) {
  it(`retains resource enforcement with input -an (${JSON.stringify(limits)})`, async () => {
    const result = await run(["-an", "-i", "/first.wav", "-i", "/second.wav", "-f", "s16le", "/out.pcm"], { limits });
    assert.notEqual(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.writes, []);
    assert.equal(result.volume.readFileSync("/out.pcm", "utf8"), "unchanged");
  });
}

it("cancels before input reads or destination mutation", async () => {
  const signal = AbortSignal.abort(new Error("cancelled"));
  await assert.rejects(run(["-an", "-i", "/first.wav", "-i", "/second.wav", "-f", "s16le", "/out.pcm"], {}, signal), /cancelled/);
});

it("retains the video frame budget while audio is disabled on an input", async () => {
  const result = await run(["-an", "-f", "lavfi", "-i", "color=c=red:s=2x2:r=1:d=1", "-f", "null", "/dev/null"], { limits: { maxFrames: 0 } });
  assert.notEqual(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.writes, []);
});

it("retains the raw PCM packet budget with an input disabled", async () => {
  const result = await run(["-an", "-i", "/first.wav", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/second.pcm", "-f", "s16le", "/out.pcm"], { limits: { maxSamplesPerTrack: 0 } });
  assert.notEqual(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.writes, []);
});
