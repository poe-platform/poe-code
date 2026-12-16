import { describe, expect, it } from "vitest";
import { allMediaAsts, mp4Ast } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfprobeCommand, formatIntrospectionOutput, evalSyncFfprobe } from "./media.js";

const rows = (output: string) => output.split("\n").map(line => line.trim().split(" ").filter(Boolean));

describe("portable media capability discovery", () => {
  it("does not confuse container stream-copy support with codecs", () => {
    const plugins = allMediaAsts();
    const codecs = rows(formatIntrospectionOutput("-codecs", plugins));
    expect(codecs.find(row => row[1] === "hevc")?.[0]?.slice(0, 3)).toBe("..V");
    expect(codecs.find(row => row[1] === "h264")?.[0]?.slice(0, 3)).toBe("DEV");
    for (const [flag, heading] of [["-encoders", "Encoders:"], ["-decoders", "Decoders:"]]) {
      const output = formatIntrospectionOutput(flag!, plugins);
      expect(output.startsWith(heading! + "\n")).toBe(true);
      expect(rows(output).some(row => row[1] === "hevc")).toBe(false);
      expect(rows(output).find(row => row[1] === "pcm_s16le")?.[0]).toBe("A.....");
    }
    expect(codecs.find(row => row[1] === "apng")?.[0]?.slice(0, 3)).toBe("D.V");
    expect(rows(formatIntrospectionOutput("-encoders", plugins)).some(row => row[1] === "apng")).toBe(false);
    expect(rows(formatIntrospectionOutput("-encoders", plugins)).find(row => row[1] === "libx264")?.[0]).toBe("V.....");
    expect(rows(formatIntrospectionOutput("-decoders", plugins)).some(row => row[1] === "libx264")).toBe(false);
  });

  it("honors registered container directions without inventing custom codecs", () => {
    const input = { ...mp4Ast(), canMux: false, supportedVideoCodecs: ["h264", "custom", "constructor"], supportedAudioCodecs: [] };
    const codecs = rows(formatIntrospectionOutput("-codecs", [input, input]));
    expect(codecs.filter(row => row[1] === "h264")).toHaveLength(1);
    expect(codecs.find(row => row[1] === "h264")?.[0]?.slice(0, 3)).toBe("D.V");
    expect(codecs.find(row => row[1] === "custom")?.[0]?.slice(0, 3)).toBe("..V");
    expect(rows(formatIntrospectionOutput("-encoders", [input])).some(row => row[1] === "libx264")).toBe(false);
    const output = { ...input, canDemux: false, canMux: true };
    expect(rows(formatIntrospectionOutput("-codecs", [input, output])).find(row => row[1] === "h264")?.[0]?.slice(0, 3)).toBe("DEV");
  });

  it("lists implemented audio, video, source and graph filters", () => {
    const filters = rows(formatIntrospectionOutput("-filters", []));
    for (const [name, signature] of [
      ["scale", "V->V"], ["drawtext", "V->V"], ["volume", "A->A"],
      ["gblur", "V->V"], ["reverse", "V->V"], ["xfade", "VV->V"],
      ["aresample", "A->A"], ["loudnorm", "A->A"], ["amix", "N->A"],
      ["sine", "|->A"], ["testsrc", "|->V"], ["showwavespic", "A->V"]
    ]) expect(filters.find(row => row[0] === name)?.[1], name).toBe(signature);
    const names = filters.slice(1).filter(row => row.length).map(row => row[0]);
    expect(new Set(names).size).toBe(names.length);
    expect(names).not.toContain("scale_cuda");
  });

  it("returns the shared discovery result from ffprobe without touching input or files", async () => {
    const fs = createMemoryFuseFileSystem();
    const stdout: Uint8Array[] = [];
    const stderr: Uint8Array[] = [];
    try {
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-decoders"], fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () { yield new Uint8Array(); throw new Error("introspection consumed stdin"); })(),
        stdout: { async write(bytes) { stdout.push(bytes); } },
        stderr: { async write(bytes) { stderr.push(bytes); } }
      });
      expect(result.exitCode).toBe(0);
      expect(stderr).toEqual([]);
      expect(Buffer.concat(stdout).toString()).toBe(formatIntrospectionOutput("-decoders", allMediaAsts(), "ffprobe"));
      expect(Buffer.concat(stdout).toString()).toContain("Decoders:");
      expect(evalSyncFfprobe(undefined, ["-filters"], () => { throw new Error("read input"); })).toContain("loudnorm");
    } finally { await fs.destroy(); }
  });
});
