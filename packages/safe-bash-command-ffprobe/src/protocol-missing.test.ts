import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfprobeCommand, evalSyncFfprobe, formatIntrospectionOutput } from "./media.js";

// Recorded FFmpeg and FFprobe 7.0.2 stdout; both exit 0 with empty stderr.
const reports = [
  ["absent_local", "Unknown protocol 'absent_local'.\n"],
  ["missing_test", "Unknown protocol 'missing_test'.\n"]
] as const;

it("preserves unknown protocol names through every help alias", () => {
  for (const [name, expected] of reports) {
    for (const flag of ["-h", "-?", "-help", "--help"]) {
      for (const command of ["ffmpeg", "ffprobe"] as const) {
        expect(formatIntrospectionOutput(flag, [], command, `protocol=${name}`)).toBe(expected);
      }
      expect(evalSyncFfprobe(undefined, ["-hide_banner", flag, `protocol=${name}`])).toBe(expected);
    }
  }
});

it("preserves case and UTF-8 names without changing the protocol catalog", () => {
  for (const name of ["Missing_É", "constructor", "__proto__", ""]) {
    expect(formatIntrospectionOutput("-h", [], "ffprobe", `protocol=${name}`))
      .toBe(`Unknown protocol '${name}'.\n`);
  }
  expect(formatIntrospectionOutput("-protocols", [])).toBe(
    "Supported file protocols:\nInput:\n  file\n  pipe\n  concat\n  data\n  subfile\nOutput:\n  file\n  pipe\n");
  for (const name of ["concat", "data"]) {
    expect(formatIntrospectionOutput("-h", [], "ffprobe", `protocol=${name}`))
      .not.toContain("Unknown protocol");
  }
});

for (const [name, expected] of [...reports, ["Missing_É", "Unknown protocol 'Missing_É'.\n"]]) {
  for (const fits of [true, false]) {
    it(`bounds ${name} help before writing (fits: ${fits}) without reading stdin`, async () => {
      const fs = createMemoryFuseFileSystem();
      let stdout = "", stderr = "";
      const maxOutputBytes = new TextEncoder().encode(expected).length - (fits ? 0 : 1);
      try {
        const result = await createFfprobeCommand({ limits: { maxOutputBytes } }).execute({
          command: "ffprobe", args: ["-hide_banner", "-h", `protocol=${name}`], fs, cwd: "/", env: {},
          signal: new AbortController().signal,
          stdin: (async function* () { throw new Error("help consumed stdin"); yield new Uint8Array(); })(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        expect(result.exitCode).toBe(fits ? 0 : 1);
        expect(stdout).toBe(fits ? expected : "");
        if (fits) expect(stderr).toBe("");
        else expect(stderr).toContain("maxOutputBytes");
      } finally { await fs.destroy(); }
    });
  }
}
