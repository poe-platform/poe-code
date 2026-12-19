import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";
import inputs from "./fixtures/stream-limit.json" with { type: "json" };

async function probe(format: keyof typeof inputs, maxStreams?: number, args = ["-show_entries", "stream=index,codec_type"]) {
  const fs = createMemoryFuseFileSystem();
  const path = `/in.${format}`;
  await writeFuseFile(fs, path, Buffer.from(inputs[format], "hex"));
  let stdout = "", stderr = "";
  try {
    const result = await createFfprobeCommand({ limits: { maxStreams } }).execute({
      command: "ffprobe", ...createCommandArguments(["-v", "error", ...args, "-of", "json", path]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

for (const format of Object.keys(inputs) as (keyof typeof inputs)[]) {
  it(`admits exactly one ${format} stream before publishing metadata`, async () => {
    const control = await probe(format);
    expect(control.exitCode).toBe(0);
    expect(control.stderr).toBe("");
    expect(JSON.parse(control.stdout).streams).toEqual([{ index: 0, codec_type: format === "wav" ? "audio" : "video" }]);
    expect(await probe(format, 1)).toEqual(control);
    const rejected = await probe(format, 0);
    expect(rejected.exitCode).toBe(1);
    expect(rejected.stderr).toContain("maxStreams");
    expect(rejected.stdout).toBe("");
  });
}

it.each([
  ["-show_error", "-show_streams"],
  ["-show_format"],
  ["-show_streams", "-select_streams", "a"],
  ["-show_streams", "-read_intervals", "%+#1"]
])("enforces stream admission before output selection: %j", async (...args) => {
  const rejected = await probe("png", 0, args);
  expect(rejected.exitCode).toBe(1);
  expect(rejected.stderr).toContain("maxStreams");
  expect(rejected.stdout).toBe("");
});
