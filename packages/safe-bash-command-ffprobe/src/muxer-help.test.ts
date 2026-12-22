import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfprobeCommand, evalSyncFfprobe, formatIntrospectionOutput, getDefaultMediaRegistry } from "./media.js";

// FFmpeg 7.0.2 headers, excluding unsupported native AVOptions.
const wav = "Muxer wav [WAV / WAVE (Waveform Audio)]:\n    Common extensions: wav.\n    Mime type: audio/x-wav.\n    Default audio codec: pcm_s16le.\n";
const w64 = "Muxer w64 [Sony Wave64]:\n    Common extensions: w64.\n    Mime type: audio/x-w64.\n    Default audio codec: pcm_s16le.\n";

it("describes supported muxers through every help alias", () => {
  const { astPlugins } = getDefaultMediaRegistry();
  for (const flag of ["-h", "-?", "-help", "--help"]) {
    for (const [name, report] of [["wav", wav], ["w64", w64]]) {
      expect(formatIntrospectionOutput(flag, astPlugins, "ffprobe", `muxer=${name}`)).toBe(report);
      expect(evalSyncFfprobe(undefined, ["-hide_banner", flag, `muxer=${name}`])).toBe(report);
    }
    expect(formatIntrospectionOutput(flag, astPlugins, "ffprobe")).toBe(
      "Multimedia stream analyzer (safe-bash pure-AST engine)\nusage: ffprobe [options] input_file\n");
  }
});

it("only describes registered muxers and supported codecs", () => {
  const { astPlugins } = getDefaultMediaRegistry();
  const plugin = astPlugins.find(plugin => plugin.formatName === "wav")!;
  for (const plugins of [[], [{ ...plugin, canMux: false }]]) {
    expect(formatIntrospectionOutput("-h", plugins, "ffprobe", "muxer=wav")).toBe("Unknown format 'wav'.\n");
  }
  expect(formatIntrospectionOutput("-h", [{ ...plugin, supportedAudioCodecs: [] }], "ffprobe", "muxer=wav"))
    .not.toContain("Default audio codec");
  for (const plugin of astPlugins.filter(plugin => plugin.canMux)) {
    for (const name of plugin.formatName.split(",")) {
      expect(formatIntrospectionOutput("-h", [plugin], "ffprobe", `muxer=${name}`)).toContain(`Muxer ${name} [`);
    }
  }
  expect(formatIntrospectionOutput("-muxers", astPlugins, "ffprobe", "muxer=wav")).toContain("File formats:");
});

for (const maxOutputBytes of [wav.length, wav.length - 1]) {
  it(`checks the ${maxOutputBytes}-byte budget before writing muxer help`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "";
    try {
      const result = await createFfprobeCommand({ limits: { maxOutputBytes } }).execute({
        command: "ffprobe", args: ["-hide_banner", "-h", "muxer=wav"], fs, cwd: "/", env: {},
        signal: new AbortController().signal,
        stdin: (async function* () { throw new Error("read stdin"); yield new Uint8Array(); })(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      expect(result.exitCode).toBe(maxOutputBytes === wav.length ? 0 : 1);
      expect(stdout).toBe(maxOutputBytes === wav.length ? wav : "");
      if (maxOutputBytes === wav.length) expect(stderr).toBe("");
      else expect(stderr).toContain("maxOutputBytes");
    } finally { await fs.destroy(); }
  });
}
