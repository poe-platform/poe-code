import { expect, it, onTestFinished } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe 7.0.2 output for 513 mono PCM samples at 8000 Hz.
for (const explicit of [false, true]) for (const sexagesimal of [false, true]) {
  it(`formats frame units with explicit WAV=${explicit}, sexagesimal=${sexagesimal}`, async () => {
    const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(513)] });
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.wav", bytes);
    const args = ["-v", "error", "-unit", ...(sexagesimal ? ["-sexagesimal"] : []),
      ...(explicit ? ["-f", "wav"] : []), "-show_entries",
      "frame=pts,pts_time,best_effort_timestamp_time,duration,duration_time,pkt_pos,pkt_size,nb_samples",
      "-of", "json", "/in.wav"];
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: {
      maxInputBytes: 1070, maxOutputBytes: 32768, maxMemoryBytes: 8388608, maxCpuMs: 1000
    } }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    const expected = { frames: [{
      pts: 0, pts_time: sexagesimal ? "0:00:00.000000" : "0.000000 s",
      best_effort_timestamp_time: sexagesimal ? "0:00:00.000000" : "0.000000 s",
      duration: 512, duration_time: sexagesimal ? "0:00:00.064000" : "0.064000 s",
      pkt_pos: "44", pkt_size: "1024 byte", nb_samples: 512
    }, {
      pts: 512, pts_time: sexagesimal ? "0:00:00.064000" : "0.064000 s",
      best_effort_timestamp_time: sexagesimal ? "0:00:00.064000" : "0.064000 s",
      duration: 1, duration_time: sexagesimal ? "0:00:00.000125" : "0.000125 s",
      pkt_pos: "1068", pkt_size: "2 byte", nb_samples: 1
    }] };
    expect(JSON.parse(stdout)).toEqual(expected);
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
  });
}
