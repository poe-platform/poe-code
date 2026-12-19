import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import cases from "./fixtures/image-frame-position.json" with { type: "json" };

// Recorded FFprobe WASM 5.1.4 JSON. img2dec.c assigns physical positions
// in pipe mode; explicit image2 inputs have no frame packet position.
it.each(cases)("preserves piped image frame positions: $name", async ({ args, inputHex, expected }) => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, args.at(-1)!, Buffer.from(inputHex, "hex"));
    for (const explicit of [false, true]) {
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(explicit ? ["-f", "image2", ...args] : args),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, stderr).toBe(0);
      expect(stderr).toBe("");
      expect(JSON.parse(stdout)).toEqual(explicit ? {
        frames: expected.frames.map(({ key_frame, pts, pkt_size }) => ({ key_frame, pts, pkt_size }))
      } : expected);
    }
  } finally { await fs.destroy(); }
});

it.each([cases[0]!, cases[2]!])("retains frame positions synchronously: $name", ({ args, inputHex, expected }) => {
  const bytes = Buffer.from(inputHex, "hex");
  expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
  expect(JSON.parse(evalSyncFfprobe(undefined, ["-f", "image2", ...args], () => bytes)!)).toEqual({
    frames: expected.frames.map(({ key_frame, pts, pkt_size }) => ({ key_frame, pts, pkt_size }))
  });
});

it("preserves the stdin image packet position and packet/frame counts", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = Buffer.from(cases[0]!.inputHex, "hex");
  let stdout = "", stderr = "";
  try {
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments([
        "-v", "error", "-count_packets", "-count_frames", "-show_entries",
        "frame=pkt_pos:packet=pos:stream=nb_read_packets,nb_read_frames", "-of", "json", "-"
      ]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(JSON.parse(stdout)).toMatchObject({
      packets_and_frames: [{ type: "packet", pos: "0" }, { type: "frame", pkt_pos: "0" }],
      streams: [{ nb_read_frames: "1", nb_read_packets: "1" }]
    });
  } finally { await fs.destroy(); }
});
