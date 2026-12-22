import { expect, it } from "vitest";
import { allMediaAsts, mp4Ast } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfprobeCommand, evalSyncFfprobe, formatIntrospectionOutput } from "./media.js";

// FFmpeg 7.0.2 descriptions; max_size reflects the portable parser's range.
const wav = "Demuxer wav [WAV / WAVE (Waveform Audio)]:\nWAV demuxer AVOptions:\n  -ignore_length     <boolean>    .D......... Ignore length (default false)\n  -max_size          <int>        .D......... max size of single packet (from 0 to 2147483647) (default 0)\n\n";

async function run(args: string[], maxOutputBytes?: number) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createFfprobeCommand({ limits: { maxOutputBytes } }).execute({
      command: "ffprobe", args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () { throw new Error("help consumed stdin"); yield new Uint8Array(); })(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { exitCode: result.exitCode, stdout, stderr };
  } finally { await fs.destroy(); }
}

for (const flag of ["-h", "-?", "-help", "--help"]) {
  it(`returns portable demuxer metadata for ${flag}`, async () => {
    for (const [name, stdout] of [["wav", wav], ["ogg", "Demuxer ogg [Ogg]:\n"]]) {
      const args = ["-hide_banner", flag, `demuxer=${name}`];
      expect(evalSyncFfprobe(undefined, args)).toBe(stdout);
      expect(await run(args)).toEqual({ exitCode: 0, stdout, stderr: "" });
    }
  });
}

it("describes every registered demuxer alias without advertising unavailable formats", () => {
  const plugins = allMediaAsts();
  for (const plugin of plugins.filter(plugin => plugin.canDemux)) {
    for (const name of plugin.formatName.split(",")) {
      expect(formatIntrospectionOutput("-h", plugins, "ffprobe", `demuxer=${name}`))
        .toContain(`Demuxer ${plugin.formatName} [`);
    }
  }
  for (const name of ["absent", "constructor", "", "WAV"]) {
    expect(formatIntrospectionOutput("-h", plugins, "ffprobe", `demuxer=${name}`))
      .toBe(`Unknown format '${name}'.\n`);
  }
  expect(formatIntrospectionOutput("-h", [{ ...mp4Ast(), canDemux: false }], "ffprobe", "demuxer=mp4"))
    .toBe("Unknown format 'mp4'.\n");
});

it("preserves plain help and checks the complete UTF-8 output before writing", async () => {
  const stdout = "Multimedia stream analyzer (safe-bash pure-AST engine)\nusage: ffprobe [options] input_file\n";
  expect(evalSyncFfprobe(undefined, ["-h"])).toBe(stdout);
  expect(await run(["-h"])).toEqual({ exitCode: 0, stdout, stderr: "" });
  const args = ["-h", "demuxer=wav"];
  expect(await run(args, Buffer.byteLength(wav))).toEqual({ exitCode: 0, stdout: wav, stderr: "" });
  const limited = await run(args, Buffer.byteLength(wav) - 1);
  expect(limited.exitCode).toBe(1);
  expect(limited.stdout).toBe("");
  expect(limited.stderr).toContain("maxOutputBytes");
});
