import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { wavAst, type MediaAstPlugin } from "@poe-code/mp4-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// FFprobe 7.0.2: six 512-sample PCM16 packets at 8 kHz, no container start_time.
const wav = Buffer.alloc(44 + 6144);
Buffer.from("524946462418000057415645666d74201000000001000100401f0000803e0000020010006461746100180000", "hex").copy(wav);

async function probe(interval: string, mode: string, explicit: boolean, selector = "", asts?: readonly MediaAstPlugin[]) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", wav);
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand({ asts, limits: {
    maxInputBytes: wav.length, maxOutputBytes: 8192, maxMemoryBytes: 8388608, maxCpuMs: 1000
  } }).execute({
    command: "ffprobe", ...createCommandArguments(["-v", "error", "-read_intervals", interval,
      ...(explicit ? ["-f", "wav"] : []), ...(selector ? ["-select_streams", selector] : []),
      ...(mode === "count" ? ["-count_packets", "-count_frames"] : []), "-show_entries",
      mode === "count" ? "stream=nb_read_packets,nb_read_frames" : `${mode}=pts`, "-of", "json", "/in.wav"]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  return { ...result, stdout, stderr };
}

for (const explicit of [false, true]) for (const mode of ["packet", "frame", "count"]) {
  for (const [interval, selector] of [
    ["+0%+#1", ""], ["+64ms%+#1", ""], ["%+#1,+0%+#1", "v"]
  ] as const) it(`rejects undefined relative WAV timestamps (${interval}, ${selector}, ${mode}, explicit=${explicit})`, async () => {
    const result = await probe(interval, mode, explicit, selector);
    expect(result.exitCode, result.stderr).toBe(1);
    expect(result.stderr).toContain("Could not seek to relative position since current timestamp is not defined");
  });

  for (const [interval, pts] of [
    ["64ms%+#1", [512]], ["%+#1,+64ms%+#1", [0, 1024]], ["%+#0,+0%+#1", [0]]
  ] as const) it(`preserves valid WAV seeks (${interval}, ${mode}, explicit=${explicit})`, async () => {
    const result = await probe(interval, mode, explicit);
    expect(result.exitCode, result.stderr).toBe(0);
    const output = JSON.parse(result.stdout);
    if (mode === "count") {
      expect(output.streams).toEqual([{ nb_read_packets: String(pts.length), nb_read_frames: String(pts.length) }]);
      expect(output.packets).toBeUndefined();
      expect(output.frames).toBeUndefined();
    } else expect(output).toEqual({ [`${mode}s`]: pts.map(pts => ({ pts })) });
  });
}

for (const timestamps of ["missing", "dts", "preserved"]) {
  it(`uses only available selected packet timestamps (${timestamps})`, async () => {
    const base = wavAst().probe(wav, { showPackets: true });
    const packets = base.packets!.map((packet, index) => {
      if (timestamps === "preserved" && index !== 2) return packet;
      const { pts: ignoredPts, pts_time: ignoredPtsTime, ...withoutPts } = packet;
      if (timestamps === "dts") return withoutPts;
      const { dts: ignoredDts, dts_time: ignoredDtsTime, ...untimed } = withoutPts;
      return untimed;
    });
    const plugin: MediaAstPlugin = { ...wavAst(), async probeRecords() {
      return { ...base, packets };
    } };
    const interval = timestamps === "dts" ? "%+0.064,+0%+#1" : timestamps === "preserved" ? "%+#2,+0%+#1" : "%+#1,+0%+#1";
    const result = await probe(interval, "packet", true, "", [plugin]);
    expect(result.exitCode, result.stderr).toBe(timestamps === "missing" ? 1 : 0);
    if (timestamps === "missing")
      expect(result.stderr).toContain("Could not seek to relative position since current timestamp is not defined");
    else expect(JSON.parse(result.stdout).packets).toEqual(timestamps === "dts" ? [{}, {}] : [{ pts: 0 }, { pts: 512 }, { pts: 512 }]);
  });
}
