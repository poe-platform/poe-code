import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs";
import { createFfprobeCommand, evalSyncFfprobe, formatIntrospectionOutput } from "./media.js";

// FFmpeg 7.0.2 -bsfs layout, restricted to implemented portable packet filters.
const catalog = "Bitstream filters:\naac_adtstoasc\nav1_metadata\nchomp\nfilter_units\nh264_metadata\nh264_mp4toannexb\nhevc_metadata\nmov2textsub\nnoise\nnull\nopus_metadata\npcm_rechunk\nsetts\ntext2movsub\nvp9_metadata\n\n";

it("keeps the bitstream catalog separate from audio/video filters", () => {
  for (const command of ["ffmpeg", "ffprobe"] as const) {
    expect(formatIntrospectionOutput("-bsfs", [], command)).toBe(catalog);
    const filters = formatIntrospectionOutput("-filters", [], command);
    expect(filters).toMatch(/^Filters:\n/);
    expect(filters).not.toContain("aac_adtstoasc");
    expect(filters).not.toContain("filter_units");
  }
});

for (const args of [["-bsfs"], ["-hide_banner", "-bsfs"]]) {
  for (const maxOutputBytes of [catalog.length, catalog.length - 1]) {
    it(`lists bitstream filters without input: ${args.join(" ")}, limit ${maxOutputBytes}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = vi.fn(() => { throw new Error("Discovery read input"); });
      vi.spyOn(fs, "open").mockImplementation(input);
      let stdout = "", stderr = "";
      try {
        const result = await createFfprobeCommand({ limits: { maxOutputBytes } }).execute({
          command: "ffprobe", args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() { yield input(); } },
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        if (maxOutputBytes < catalog.length) {
          expect(result.exitCode).toBe(1);
          expect(stdout).toBe("");
          expect(stderr).toContain("maxOutputBytes");
        } else {
          expect(result.exitCode).toBe(0);
          expect(stdout).toBe(catalog);
          expect(stderr).toBe("");
          expect(evalSyncFfprobe(undefined, args, input)).toBe(catalog);
        }
        expect(input).not.toHaveBeenCalled();
        expect(await readFuseDirectory(fs, "/")).toEqual([]);
      } finally { await fs.destroy(); }
    });
  }
}
