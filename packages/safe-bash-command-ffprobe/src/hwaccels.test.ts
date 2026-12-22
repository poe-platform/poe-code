import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfprobeCommand, evalSyncFfprobe, formatIntrospectionOutput } from "./media.js";

// Recorded FFmpeg 7.0.2 heading and trailing blank line, with no portable accelerators.
const report = "Hardware acceleration methods:\n\n";

it("formats only the portable hardware acceleration inventory", () => {
  expect(formatIntrospectionOutput("-hwaccels", [], "ffprobe")).toBe(report);
  expect(formatIntrospectionOutput("-hwaccels", [], "ffmpeg")).toBe(report);
  expect(evalSyncFfprobe(undefined, ["-hide_banner", "-hwaccels"], () => { throw new Error("read input"); })).toBe(report);
});

for (const maxOutputBytes of [report.length, report.length - 1]) {
  it(`lists hardware acceleration without input within a ${maxOutputBytes}-byte output budget`, async () => {
    const fs = createMemoryFuseFileSystem();
    const open = vi.spyOn(fs, "open").mockImplementation(() => { throw new Error("open input"); });
    let stdout = "", stderr = "";
    try {
      const result = await createFfprobeCommand({ limits: { maxOutputBytes, maxInputBytes: 1 } }).execute({
        command: "ffprobe", args: ["-hide_banner", "-hwaccels"], fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { [Symbol.asyncIterator]() { throw new Error("read stdin"); } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      expect(open).not.toHaveBeenCalled();
      if (maxOutputBytes === report.length) {
        expect(result.exitCode, stderr).toBe(0);
        expect(stdout).toBe(report);
        expect(stderr).toBe("");
      } else {
        expect(result.exitCode).toBe(1);
        expect(stdout).toBe("");
        expect(stderr).toContain("maxOutputBytes");
      }
    } finally { open.mockRestore(); await fs.destroy(); }
  });
}
