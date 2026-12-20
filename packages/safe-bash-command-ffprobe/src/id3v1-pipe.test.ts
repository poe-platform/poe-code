import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixture from "./fixtures/id3v1-pipe.json" with { type: "json" };

for (const filename of ["pipe:0", "-", "pipe:", "/dev/stdin", "/dev/fd/0", "/in.mp3"]) {
  for (const options of [[], ["-f", "mp3"], ["-show_entries", "packet=stream_index"]]) {
    it(`selects ID3 metadata for ${filename} ${options.join(" ")}`, async () => {
      const bytes = Buffer.from(fixture.inputHex, "hex");
      const pipe = filename !== "/in.mp3";
      const args = [...fixture.args.slice(0, -1), ...options, filename];
      const fs = createMemoryFuseFileSystem();
      if (!pipe) await writeFuseFile(fs, filename, bytes);
      let output = "", error = "";
      let memory = -1;
      const result = await createFfprobeCommand({
        limits: { maxInputBytes: bytes.length, maxOutputBytes: 8192, maxMemoryBytes: 8 * 1024 * 1024 },
        onMetrics(stats) { memory = stats.currentMemoryBytes; }
      }).execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          if (pipe) for (let at = 0; at < bytes.length; at += 97) yield bytes.subarray(at, at + 97);
        } },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { error += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, error).toBe(0);
      const expected = pipe ? fixture.expected.format : { tags: { title: "Title" } };
      expect(JSON.parse(output).format).toEqual(expected);
      expect(JSON.parse(evalSyncFfprobe(pipe ? bytes : undefined, args, () => bytes)!).format).toEqual(expected);
      expect(memory).toBe(0);
    });
  }
}

it("keeps leading ID3v2 metadata on stdin alongside an ID3v1 trailer", async () => {
  const bytes = Buffer.from("4944330400000000000e54495432000000040000034e6577" + fixture.inputHex, "hex");
  const args = [...fixture.args];
  let output = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write() {} }
  });
  expect(result.exitCode).toBe(0);
  const expected = { format: { tags: { title: "New" } } };
  expect(JSON.parse(output)).toEqual(expected);
  expect(JSON.parse(evalSyncFfprobe(bytes, args)!)).toEqual(expected);
});
