import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/jpeg-display-matrix.json", import.meta.url), "utf8"));
const jpeg = Buffer.from(fixture.jpegHex, "hex");
const exif = Buffer.from("ffe1002245786966000049492a0008000000010012010300010000000500000000000000", "hex");
const bytes = Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]);

it("projects JPEG frame matrices through file, stdin and synchronous probes", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.jpg", bytes);
  for (const target of ["/in.jpg", "-"]) {
    const args = ["-v", "error", "-show_entries", "frame=width,height:frame_side_data=side_data_type,displaymatrix,rotation", "-of", "json", target];
    let output = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { throw new Error(new TextDecoder().decode(chunk)); } }
    });
    const expected = { frames: [{ width: 4, height: 2, side_data_list: fixture.sideData }] };
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(output)).toEqual(expected);
    expect(JSON.parse(evalSyncFfprobe(target === "-" ? bytes : undefined, args, () => bytes)!)).toEqual(expected);
  }
  const selected = evalSyncFfprobe(bytes, ["-show_entries", "frame_side_data=rotation", "-of", "json", "-"], () => bytes);
  expect(JSON.parse(selected!)).toEqual({ frames: [{ side_data_list: [{ rotation: -90 }] }] });
});
