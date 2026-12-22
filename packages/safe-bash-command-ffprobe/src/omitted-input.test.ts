import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

async function fixture(args: string[]) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in", new Uint8Array(0));
  let stdout = "", stderr = "";
  const context: CommandContext = {
    command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  };
  return { context, get stdout() { return stdout; }, get stderr() { return stderr; } };
}

// Recorded FFprobe 7.0.2-static stdout and status; preserve our existing diagnostic.
it.each([
  ["-v", "error", "-of", "json"],
  ["-v", "error", "-of", "json", "-show_error"],
  ["-v", "error", "-of", "json=compact=1"],
  ["-v", "error", "-of", "json=compact=1", "-show_error"],
])("finishes the JSON writer with no input: %j", async (...args) => {
  const f = await fixture(args);
  expect(await createFfprobeCommand().execute(f.context)).toEqual({ exitCode: 1 });
  expect(f.stdout).toBe("{\n\n}\n");
  expect(f.stderr).toBe("ffprobe: must specify an input file\n");
  expect(evalSyncFfprobe(undefined, args)).toBeUndefined();
});

it("does not emit requested input sections or an error section without an input", async () => {
  const f = await fixture(["-of", "json", "-show_error", "-show_streams", "-show_frames",
    "-show_packets", "-show_format", "-show_chapters", "-show_entries", "stream=codec_name"]);
  expect(await createFfprobeCommand().execute(f.context)).toEqual({ exitCode: 1 });
  expect(f.stdout).toBe("{\n\n}\n");
});

it.each([4, 5])("admits the whole missing-input report within %i output bytes", async maxOutputBytes => {
  const f = await fixture(["-of", "json", "-show_error"]);
  expect(await createFfprobeCommand({ limits: { maxOutputBytes } }).execute(f.context)).toEqual({ exitCode: 1 });
  expect(f.stdout).toBe(maxOutputBytes === 5 ? "{\n\n}\n" : "");
  expect(f.stderr).toContain(maxOutputBytes === 5 ? "must specify an input file" : "maxOutputBytes");
});

it("preserves cancellation without publishing a missing-input report", async () => {
  const f = await fixture(["-of", "json", "-show_error"]), reason = new Error("cancel probe");
  await expect(createFfprobeCommand().execute({ ...f.context, signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  expect(f.stdout).toBe("");
  expect(f.stderr).toBe("");
});

it("preserves parent resource denial before publishing the missing-input report", async () => {
  const f = await fixture(["-of", "json", "-show_error"]), reason = new Error("parent CPU limit");
  let checks = 0;
  await expect(createFfprobeCommand().execute({ ...f.context,
    checkBudget() { if (++checks > 1) throw reason; },
  })).rejects.toBe(reason);
  expect(f.stdout).toBe("");
  expect(f.stderr).toBe("");
});

it("does not retry a failed missing-input report writer", async () => {
  const f = await fixture(["-of", "json", "-show_error"]);
  const write = vi.fn(async () => { throw new Error("sink failed"); });
  expect(await createFfprobeCommand().execute({ ...f.context, stdout: { write } })).toEqual({ exitCode: 1 });
  expect(write).toHaveBeenCalledTimes(1);
  expect(f.stdout).toBe("");
  expect(f.stderr).toBe("ffprobe: sink failed\n");
});
