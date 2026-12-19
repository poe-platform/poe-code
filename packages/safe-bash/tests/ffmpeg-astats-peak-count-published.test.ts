import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg af_astats.c writes min_count + max_count for Peak_count, then
// overwrites the channel key with abs_peak_count when Abs_Peak_count is selected.
// Overall keeps separate keys. Channel 1 is constant; channel 2 has unequal extrema.
for (const reset of [0, 1, 2]) {
  for (const selection of ["Peak_count", "Abs_Peak_count", "Peak_count+Abs_Peak_count", "default"]) {
    it(`bundled astats preserves selected peak counters, PCM and frame metadata: ${selection}, reset=${reset}`, async () => {
      const input = Buffer.alloc(9 * 2 * 2);
      for (let i = 0; i < 9; i++) {
        input.writeInt16LE(1024, i * 4);
        input.writeInt16LE([8192, -4096, -4096, 0][i % 4]!, i * 4 + 2);
      }
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in", input);
        const errors: Uint8Array[] = [];
        const mask = selection === "default" ? "" : `:measure_perchannel=${selection}:measure_overall=${selection}`;
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in", "-af",
            `asetnsamples=n=4:p=0,asetpts=PTS+8000,ametadata=add:key=audit:value=kept,astats=metadata=1:reset=${reset}${mask},ametadata=print:file=/tags`,
            "-f", "s16le", "/out"],
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.equal(Buffer.concat(errors).toString(), "");
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);

        // Expected counts: [channel 1 extrema, channel 2 extrema,
        // channel 1 absolute peaks, channel 2 absolute peaks], by output frame.
        const counts = reset === 0 ? [[8, 3, 4, 1], [16, 6, 8, 2], [18, 7, 9, 3]]
          : reset === 1 ? [[8, 3, 4, 1], [8, 3, 4, 1], [2, 2, 1, 1]]
            : [[8, 3, 4, 1], [16, 6, 8, 2], [2, 2, 1, 1]];
        const expected = counts.map(([peak1, peak2, absolute1, absolute2], frame) => {
          const absolute = selection !== "Peak_count";
          let tags = `frame:${frame}    pts:${8000 + frame * 4}    pts_time:${["1", "1.0005", "1.001"][frame]}\naudit=kept\n`;
          tags += `lavfi.astats.1.Peak_count=${(absolute ? absolute1! : peak1!).toFixed(6)}\n`;
          tags += `lavfi.astats.2.Peak_count=${(absolute ? absolute2! : peak2!).toFixed(6)}\n`;
          if (selection !== "Abs_Peak_count") tags += `lavfi.astats.Overall.Peak_count=${((peak1! + peak2!) / 2).toFixed(6)}\n`;
          if (absolute) tags += `lavfi.astats.Overall.Abs_Peak_count=${((absolute1! + absolute2!) / 2).toFixed(6)}\n`;
          return tags;
        }).join("");
        const tags = Buffer.from(await readFuseFile(fs, "/tags")).toString();
        const selected = selection === "default" ? tags.split("\n").filter(line =>
          line === "" || line.startsWith("frame:") || line === "audit=kept" || line.includes("Peak_count=")
        ).join("\n") : tags;
        assert.equal(selected, expected);
      } finally { await fs.destroy(); }
    });
  }
}
