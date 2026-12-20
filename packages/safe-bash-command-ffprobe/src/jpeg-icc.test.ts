import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import cases from "./fixtures/jpeg-icc.json" with { type: "json" };

// Recorded FFprobe 5.1.4 output: single, split, and reverse three-part APP2 profiles.
for (const { name, jpeg, expected } of cases) {
  it(`reports ${name} ICC size and selected frame side data`, async () => {
    const bytes = Buffer.from(jpeg, "base64");
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.jpg", bytes);
      for (const fields of ["frame=width,height:frame_side_data", "frame=width:frame_side_data=side_data_type"]) {
        const args = ["-v", "error", "-show_entries", fields, "-of", "json", "/in.jpg"];
        let output = "";
        const result = await createFfprobeCommand({ limits: {
          maxInputBytes: bytes.length, maxOutputBytes: 8192, maxMemoryBytes: 8388608, maxCpuMs: 1000
        } }).execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { throw new Error(new TextDecoder().decode(chunk)); } }
        });
        expect(result.exitCode).toBe(0);
        expect(JSON.parse(output)).toEqual({ frames: [fields.includes("height") ? expected : {
          width: 16, side_data_list: [{ side_data_type: "ICC profile" }]
        }] });
      }
    } finally {
      await fs.destroy();
    }
  });
}

it("keeps JPEG ICC data on frames in synchronous and stream projections", () => {
  const bytes = Buffer.from(cases[0]!.jpeg, "base64");
  const args = ["-show_entries", "frame=width,height:frame_side_data=size:stream=width,height:stream_side_data", "-of", "json", "-"];
  expect(JSON.parse(evalSyncFfprobe(bytes, args, () => bytes)!)).toEqual({
    programs: [], stream_groups: [],
    frames: [{ width: 16, height: 8, side_data_list: [{ size: 2576 }] }],
    streams: [{ width: 16, height: 8 }]
  });
  // Remove the single APP2 marker, retaining the original untagged JPEG.
  const plain = Buffer.concat([bytes.subarray(0, 2), bytes.subarray(4 + bytes.readUInt16BE(4))]);
  expect(JSON.parse(evalSyncFfprobe(plain, args, () => plain)!)).toEqual({
    programs: [], stream_groups: [],
    frames: [{ width: 16, height: 8 }], streams: [{ width: 16, height: 8 }]
  });
});
