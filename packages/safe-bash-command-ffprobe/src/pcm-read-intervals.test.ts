import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";
import fixtures from "./fixtures/pcm-read-intervals.json" with { type: "json" };

// Recorded FFprobe 5.1.4 results for 8 kHz PCM16; omitted input bytes are zero.
for (const fixture of fixtures) {
  for (const sample of fixture.cases) it(`seeks ${fixture.format}/${fixture.channels} ${sample.entries} at ${sample.interval}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const bytes = Buffer.alloc(fixture.byteLength);
    Buffer.from(fixture.headerHex, "hex").copy(bytes);
    await writeFuseFile(fs, "/input", bytes);
    try {
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(["-v", "error", "-read_intervals", sample.interval,
          "-show_entries", sample.entries, "-of", "json", "/input"]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(JSON.parse(output)).toEqual(sample.expected);
    } finally { await fs.destroy(); }
  });

  for (const frames of [false, true]) it(`reuses ${fixture.format}/${fixture.channels} input across intervals, frames=${frames}`, async () => {
    const fs = createMemoryFuseFileSystem();
    // NIST permits a larger header; seek positions must retain its data offset.
    const offset = fixture.format === "nistsphere" ? 2048 : 1024;
    const bytes = Buffer.alloc(fixture.byteLength + offset - 1024);
    Buffer.from(fixture.headerHex, "hex").copy(bytes);
    if (offset === 2048) bytes.write("   2048\n", 8);
    await writeFuseFile(fs, "/input", bytes);
    const lengths: number[] = [];
    const read = fs.read.bind(fs);
    vi.spyOn(fs, "read").mockImplementation(async (...args) => {
      const chunk = await read(...args);
      lengths.push(chunk.length);
      return chunk;
    });
    try {
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxMemoryBytes: 8 * 1024 * 1024 } }).execute({
        command: "ffprobe", ...createCommandArguments(["-v", "error", "-f", fixture.format,
          "-read_intervals", "0.010%+#1,0%+#1,0.020%+#1,0.025%+#1",
          "-show_entries", frames ? "frame=pts,pkt_pos,pkt_size,nb_samples" : "packet=pts,pos,size,duration",
          "-of", "json", "/input"]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(JSON.parse(output)).toEqual({ [frames ? "frames" : "packets"]: [80, 0, 160].map(pts => ({
        pts, [frames ? "pkt_pos" : "pos"]: String(offset + pts * fixture.channels * 2),
        [frames ? "pkt_size" : "size"]: String((200 - pts) * fixture.channels * 2),
        [frames ? "nb_samples" : "duration"]: 200 - pts
      })) });
      expect(lengths.filter(length => length === bytes.length)).toHaveLength(1);
    } finally { await fs.destroy(); }
  });
}
