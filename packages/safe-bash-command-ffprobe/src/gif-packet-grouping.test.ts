import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixtures from "./fixtures/gif-packet-grouping.json" with { type: "json" };

const limits = { maxInputBytes: 8192, maxOutputBytes: 8192, maxMemoryBytes: 8388608, maxCpuMs: 1000 };
async function run(bytes: Uint8Array, args: string[], maxFrames = 10) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/clip.gif", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: { ...limits, maxFrames } }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    return { exitCode: result.exitCode, stdout, stderr };
  } finally { await fs.destroy(); }
}

// Recorded FFmpeg n7.0.2 rows for four descriptors, with omitted or zero-delay controls.
for (const kind of ["omitted", "allzero"] as const) for (const explicit of [false, true]) {
  for (const mode of ["sync", "async", "loop"] as const) {
    it(`probes ${kind} GIF counts and records: ${mode}, explicit=${explicit}`, async () => {
      const bytes = Buffer.from(fixtures[kind], "hex");
      const count = kind === "omitted" ? 1 : 4;
      const rows = Array.from({ length: count }, (_, index) => ({ pts: index * 10, duration: 10 }));
      for (const section of ["packet=pts,duration", "frame=pts,duration", "stream=nb_frames,duration_ts,nb_read_packets,nb_read_frames"]) {
        const args = ["-v", "error", ...(explicit ? ["-f", "gif"] : []), ...(mode === "loop" ? ["-ignore_loop", "0"] : []),
          "-count_packets", "-count_frames", "-show_entries", section, "-of", "json", "/clip.gif"];
        const output = mode === "sync" ? evalSyncFfprobe(undefined, args, () => bytes) : await run(bytes, args);
        const stdout = typeof output === "string" ? output : output!.stdout;
        if (typeof output !== "string") expect(output!.exitCode, output!.stderr).toBe(0);
        const parsed = JSON.parse(stdout);
        if (section.startsWith("packet")) expect(parsed.packets).toEqual(rows);
        else if (section.startsWith("frame")) expect(parsed.frames).toEqual(rows);
        else expect(parsed.streams).toEqual([{ nb_frames: "4", duration_ts: kind === "omitted" ? 0 : 40,
          nb_read_packets: String(count), nb_read_frames: String(count) }]);
      }
    });
  }
}

it("keeps frame limits on the GIF loop probe after grouping", async () => {
  const args = ["-ignore_loop", "0", "-count_frames", "-show_entries", "stream=nb_read_frames", "-of", "json", "/clip.gif"];
  const grouped = await run(Buffer.from(fixtures.omitted, "hex"), args, 1);
  expect(grouped.exitCode, grouped.stderr).toBe(0);
  expect(JSON.parse(grouped.stdout).streams).toEqual([{ nb_read_frames: "1" }]);
  const separate = await run(Buffer.from(fixtures.allzero, "hex"), args, 1);
  expect(separate.exitCode).toBe(1);
  expect(separate.stderr).toContain("maxFrames");
});
