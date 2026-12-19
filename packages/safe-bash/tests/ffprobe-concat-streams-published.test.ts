import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

test("bundled ffprobe matches declared PCM stream IDs in concat inputs", async t => {
  // Two one-second, 8 kHz mono PCM16 clips: 32,000 payload bytes in total.
  const wav = Buffer.concat([
    Buffer.from("52494646a43e000057415645666d74201000000001000100401f0000803e00000200100064617461803e0000", "hex"),
    Buffer.alloc(16000)
  ]);
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const files = "file a.wav\nduration 1\nfile b.wav\nduration 1\n";
  for (const [path, content] of Object.entries({
    "/a.wav": wav, "/b.wav": wav,
    "/implicit.ffconcat": `ffconcat version 1.0\n${files}`,
    "/declared.ffconcat": `ffconcat version 1.0\nstream\nexact_stream_id 0\n${files}`
  })) await writeFuseFile(fs, path, typeof content === "string" ? new TextEncoder().encode(content) : content);

  const command = createFfprobeCommand();
  async function probe(args: string[]) {
    let stdout = "", stderr = "";
    const result = await command.execute({
      command: "ffprobe", args: ["-v", "error", ...args, "-of", "json"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    return JSON.parse(stdout);
  }
  const fields = ["-show_packets", "-show_entries", "packet=pts,duration,size:packet_tags"];
  // Upstream PCM packets contain 512 samples; each new clip starts at its
  // declared offset even when the previous clip ends in a shorter packet.
  const packets = [0, 8000].flatMap(start => Array.from({ length: 16 }, (_, index) => {
    const duration = Math.min(512, 8000 - index * 512);
    return { pts: start + index * 512, duration, size: String(duration * 2) };
  }));
  for (const format of [[], ["-f", "concat"]]) {
    for (const input of ["/implicit.ffconcat", "/declared.ffconcat"]) {
      assert.deepEqual(await probe([...format, ...fields, input]), { packets });
    }
  }
  const counted = await probe(["-count_packets", "-show_entries", "stream=nb_read_packets", "/declared.ffconcat"]);
  assert.deepEqual(counted.streams, [{ nb_read_packets: "32" }]);
  const limited = await probe(["-read_intervals", "%+#4", ...fields, "/declared.ffconcat"]);
  assert.deepEqual(limited, { packets: packets.slice(0, 4) });
});
