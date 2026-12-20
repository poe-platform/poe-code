import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfprobeCommand } from "../../src/commands/ffprobe/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

function wav(samples = 3072, channels = 1, metadata?: "before" | "after") {
  const header = Buffer.from("524946462418000057415645666d74201000000001000100401f0000803e0000020010006461746100180000", "hex");
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(8000 * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt32LE(samples * channels * 2, 40);
  const info = Buffer.from("4c49535412000000494e464f494e414d0600000050726f626500", "hex");
  const bytes = Buffer.concat([
    header.subarray(0, 36), ...(metadata === "before" ? [info] : []),
    header.subarray(36), Buffer.alloc(samples * channels * 2), ...(metadata === "after" ? [info] : [])
  ]);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  return bytes;
}

async function probe(bytes: Uint8Array, interval: string, entries: string, options: string[] = []) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.wav", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", args: ["-v", "error", ...options, "-read_intervals", interval,
        "-show_entries", entries, "-of", "json", "/in.wav"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { [Symbol.asyncIterator]() { assert.fail("file input must not read stdin"); } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    return JSON.parse(stdout);
  } finally { await fs.destroy(); }
}

// FFprobe 7.0.2: only the exact data-end seek is empty; a failed seek past
// the data can fall back to the final packet. Later intervals can seek back.
test("bundled WAV intervals distinguish the audio end from neighboring seeks", async () => {
  const first = { pts: 0, duration: 512, size: "1024", pos: "44" };
  for (const [interval, packets] of [
    ["383875us%+#1", [{ pts: 3071, duration: 1, size: "2", pos: "6186" }]],
    ["384000us%+#1", []],
    ["384125us%+#1", [{ pts: 2560, duration: 512, size: "1024", pos: "5164" }]],
    ["384000us%+#0", []],
    ["384000us%", []],
    ["384000us%+#1,0%+#1", [first]],
    ["%+#1,384000us%+#1", [first]]
  ] as const) {
    assert.deepEqual(await probe(wav(), interval, "packet=pts,duration,size,pos"), { packets }, interval);
  }
});

for (const format of [[], ["-f", "wav"]]) {
  test(`bundled WAV EOF omits packets, frames and read counts (${format.join(" ") || "auto"})`, async () => {
    for (const section of ["packet", "frame"]) {
      assert.deepEqual(await probe(wav(), "384000us%+#1", `${section}=pts`, format), { [`${section}s`]: [] });
      assert.deepEqual(await probe(wav(), "384000us%+#1,0%+#1", `${section}=pts`, format), { [`${section}s`]: [{ pts: 0 }] });
    }
    const counts = [...format, "-count_packets", "-count_frames"];
    const entries = "stream=index,nb_read_packets,nb_read_frames";
    assert.deepEqual(await probe(wav(), "384000us%+#1", entries, counts), {
      programs: [], stream_groups: [], streams: [{ index: 0 }]
    });
    assert.deepEqual(await probe(wav(), "384000us%+#1,0%+#1", entries, counts), {
      programs: [], stream_groups: [], streams: [{ index: 0, nb_read_packets: "1", nb_read_frames: "1" }]
    });
  });
}

test("bundled WAV EOF follows the data end with leading or trailing INFO metadata", async () => {
  for (const channels of [1, 2]) for (const metadata of ["before", "after"] as const) {
    const result = await probe(wav(1024, channels, metadata), "0.128%+#1", "packet=pts:format_tags=title");
    assert.deepEqual(result, { packets: [], format: { tags: { title: "Probe" } } });
  }
});
