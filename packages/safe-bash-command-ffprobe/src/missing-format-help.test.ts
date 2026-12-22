import { expect, it } from "vitest";
import { allMediaAsts, mp4Ast } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfprobeCommand, evalSyncFfprobe, formatIntrospectionOutput } from "./media.js";

// Recorded FFmpeg 7.0.2: a missing format writes one stdout line and exits 0.
for (const flag of ["-h", "-?", "-help", "--help"]) {
  for (const target of ["muxer", "demuxer"]) {
    it(`reports absent ${target} names with ${flag}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        for (const name of ["missing_test", "absent_local"]) {
          const args = ["-hide_banner", flag, `${target}=${name}`];
          const expected = `Unknown format '${name}'.\n`;
          expect(evalSyncFfprobe(undefined, args)).toBe(expected);
          for (let repeat = 0; repeat < 2; repeat++) {
            let stdout = "", stderr = "";
            const result = await createFfprobeCommand().execute({
              args, command: "ffprobe", cwd: "/", env: {}, fs, signal: new AbortController().signal,
              stdin: (async function* () { throw new Error("help consumed stdin"); yield new Uint8Array(); })(),
              stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
              stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
            });
            expect({ exitCode: result.exitCode, stdout, stderr }).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
          }
        }
      } finally { await fs.destroy(); }
    });
  }

  it(`preserves bare ${flag}`, () => {
    expect(evalSyncFfprobe(undefined, ["-hide_banner", flag])).toBe(
      "Multimedia stream analyzer (safe-bash pure-AST engine)\nusage: ffprobe [options] input_file\n"
    );
  });
}

it("looks up format aliases only in the requested direction", () => {
  const plugins = allMediaAsts();
  for (const target of ["muxer", "demuxer"]) {
    for (const name of ["", "constructor", "MP4", "missing_é'=name"]) {
      expect(formatIntrospectionOutput("-h", plugins, "ffprobe", `${target}=${name}`))
        .toBe(`Unknown format '${name}'.\n`);
    }
    for (const name of mp4Ast().formatName.split(",")) {
      expect(formatIntrospectionOutput("-h", [mp4Ast()], "ffprobe", `${target}=${name}`))
        .not.toContain("Unknown format");
      const disabled = { ...mp4Ast(), [target === "muxer" ? "canMux" : "canDemux"]: false };
      expect(formatIntrospectionOutput("-h", [disabled], "ffprobe", `${target}=${name}`))
        .toBe(`Unknown format '${name}'.\n`);
    }
  }
});
