import { expect, it, vi } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe, type MediaCommandsOptions } from "./media.js";

const raw = Uint8Array.of(1, 2, 3);
const rawOptions = ["-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "1x1"];

async function run(args: string[], bytes: Uint8Array = raw, options: MediaCommandsOptions = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/private.raw", bytes);
  const lookup = vi.spyOn(fs, "lookup");
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand(options).execute({
    command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs, signal,
    stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  return { ...result, stdout, stderr, paths: lookup.mock.calls.map(([, name]) => new TextDecoder().decode(name)) };
}

it.each(["public", "", 'public\\"\n日本'])("reports replacement %j while reading the original file", async filename => {
  const args = [...rawOptions, "-print_filename", filename, "-show_entries", "format=filename", "-of", "json", "/private.raw"];
  const result = await run(args);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ format: { filename } });
  expect(result.paths).toContain("private.raw");
  expect(result.paths).not.toContain(filename);
  const read = vi.fn((_path: string) => raw);
  expect(JSON.parse(evalSyncFfprobe(undefined, args, read)!)).toEqual({ format: { filename } });
  expect(read.mock.calls).toEqual([["/private.raw"]]);
});

it("escapes the replacement with the selected text writer and uses the last value", async () => {
  const result = await run([...rawOptions, "-print_filename", "ignored", "-print_filename", 'a|b\\c\nd',
    "-show_entries", "format=filename", "-of", "compact", "/private.raw"]);
  expect({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }).toEqual({
    exitCode: 0, stdout: 'format|filename=a\\|b\\\\c\\nd\n', stderr: ""
  });
});

it.each([false, true])("preserves audio metadata and input semantics (stdin=%s)", async stdin => {
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(8)] }, { tags: { title: "tiny" } });
  const args = ["-show_format", "-of", "json", stdin ? "-" : "/private.raw"];
  const original = await run(args, bytes);
  expect(original.exitCode, original.stderr).toBe(0);
  const result = await run(["-print_filename", "public", ...args], bytes);
  expect(result.exitCode, result.stderr).toBe(0);
  const expected = JSON.parse(original.stdout);
  expected.format.filename = "public";
  expect(JSON.parse(result.stdout)).toEqual(expected);
  expect(JSON.parse(evalSyncFfprobe(stdin ? bytes : undefined, ["-print_filename", "public", ...args], () => bytes)!)).toEqual(expected);
});

it("rejects a missing replacement before reading input", async () => {
  const result = await run([...rawOptions, "/private.raw", "-print_filename"]);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("Missing value for -print_filename");
  expect(result.paths).toEqual([]);
});

it("keeps the replacement within the output byte limit", async () => {
  const result = await run([...rawOptions, "-print_filename", "x".repeat(100), "-show_entries", "format=filename", "-of", "json", "/private.raw"],
    raw, { limits: { maxOutputBytes: 64 } });
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("maxOutputBytes");
});

it("retains input limits with a replacement filename", async () => {
  const result = await run([...rawOptions, "-print_filename", "public", "-show_format", "/private.raw"], raw, { limits: { maxInputBytes: 2 } });
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("EFBIG");
});

it("preserves cancellation with a replacement filename", async () => {
  const reason = new Error("cancelled probe");
  await expect(run([...rawOptions, "-print_filename", "public", "-show_format", "/private.raw"], raw, {}, AbortSignal.abort(reason))).rejects.toBe(reason);
});

it("keeps writer validation enabled", async () => {
  const result = await run([...rawOptions, "-print_filename", "public", "-show_format", "-of", "json=sv=unknown", "/private.raw"]);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("Invalid string validation mode");
  expect(result.paths).toEqual([]);
});

it("does not emit a replacement when filename is not selected", async () => {
  const result = await run([...rawOptions, "-print_filename", "x".repeat(100), "-show_entries", "format=nb_streams", "-of", "json", "/private.raw"],
    raw, { limits: { maxOutputBytes: 64 } });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ format: { nb_streams: 1 } });
});

it.each(["replace", "fail"])("applies writer string validation %s to replacement text", async mode => {
  const result = await run([...rawOptions, "-print_filename", "a\udcffb", "-show_entries", "format=filename", "-of", `json=sv=${mode}:svr=?`, "/private.raw"]);
  expect(result.exitCode).toBe(mode === "fail" ? 1 : 0);
  if (mode === "replace") expect(JSON.parse(result.stdout)).toEqual({ format: { filename: "a?b" } });
  else expect(result.stderr).toContain("Invalid UTF-8");
});

it("validates replacement text in the retained audio writer", async () => {
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(8)] }, { tags: { title: "tiny" } });
  const result = await run(["-print_filename", "a\udcffb", "-show_entries", "format=filename", "-of", "json=sv=replace:svr=?", "/private.raw"], bytes);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ format: { filename: "a?b" } });
});

it("does not validate an unselected replacement filename", async () => {
  const result = await run([...rawOptions, "-print_filename", "a\udcffb", "-show_entries", "format=nb_streams", "-of", "json=sv=fail", "/private.raw"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ format: { nb_streams: 1 } });
});
