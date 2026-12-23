import { setImmediate } from "node:timers/promises";
import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav, parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { effects } from "./parameters.js";
import reference from "./help-effect-reference.json" with { type: "json" };

async function fixture(args: string[]) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const samples = Float64Array.of(0.25, 0.5, -0.25, -0.5);
  const bytes = encodeWav({ sampleRate: 8, channels: [samples] }, { bitsPerSample: 16 });
  await writeFuseFile(fs, "/in.wav", bytes);
  const stdout = vi.fn(async (_bytes: Uint8Array) => {});
  const stderr = vi.fn(async (_bytes: Uint8Array) => {});
  const accessInput = vi.fn(() => { throw new Error("Help must not access audio"); });
  const context = {
    args, cwd: "/", env: {}, signal: new AbortController().signal,
    get fs() { return accessInput(); },
    get stdin() { return accessInput(); },
    stdout: { write: stdout }, stderr: { write: stderr }
  } as unknown as CommandContext;
  return { fs, samples, bytes, stdout, stderr, accessInput, context };
}

it("covers every supported effect with a recorded synopsis", () => {
  expect(reference.cases.map(({ name }) => name).sort()).toEqual([...effects.keys()].sort());
});

it.each(reference.cases)("prints supported $name syntax in both flag forms without accessing audio", async ({ name, nativeUsage, supportedUsage }) => {
  for (const args of [["--help-effect", name], [`--help-effect=${name}`]]) {
    const { stdout, stderr, accessInput, context } = await fixture(args);
    expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 0 });
    expect(Buffer.concat(stdout.mock.calls.map(([chunk]) => chunk)).toString()).toBe(`${supportedUsage ?? nativeUsage}\n`);
    expect(stdout).toHaveBeenCalledOnce();
    expect(stderr).not.toHaveBeenCalled();
    expect(accessInput).not.toHaveBeenCalled();
  }
});

it.each([
  { args: ["--help-effect", "all"] },
  { args: ["--help-effect=all"] }
])("lists every supported effect once in alphabetical order ($args)", async ({ args }) => {
  const { stdout, stderr, accessInput, context } = await fixture(args);
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 0 });
  const expected = reference.cases.map(({ nativeUsage, supportedUsage }) => supportedUsage ?? nativeUsage).sort();
  expect(Buffer.concat(stdout.mock.calls.map(([chunk]) => chunk)).toString()).toBe(expected.join("\n") + "\n");
  expect(stdout).toHaveBeenCalledOnce();
  expect(stderr).not.toHaveBeenCalled();
  expect(accessInput).not.toHaveBeenCalled();
});

// Keep the established successful-help status; native SoX exits 1 even for known names.
it.each([
  ["--help-effect", "trim"],
  ["--help-effect=trim"],
  ["--help-effect", "trim", "in.wav", "out.wav"],
  ["-q", "--help-effect", "trim"],
  ["in.wav", "--help-effect", "trim", "out.wav"]
])("prints trim usage without accessing audio (%j)", async (...args) => {
  const { fs, bytes, stdout, stderr, accessInput, context } = await fixture(args);
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stdout.mock.calls.map(([chunk]) => chunk)).toString()).toBe("trim {position}\n");
  expect(stdout).toHaveBeenCalledOnce();
  expect(stderr).not.toHaveBeenCalled();
  expect(accessInput).not.toHaveBeenCalled();
  expect(await readFuseFile(fs, "/in.wav")).toEqual(bytes);
  await expect(readFuseFile(fs, "/out.wav")).rejects.toThrow();
});

it.each([
  { args: ["--help-effect"], error: "Missing --help-effect name" },
  { args: ["--help-effect="], error: "Missing --help-effect name" },
  { args: ["--help-effect", "unknown"], error: "Unknown effect unknown" },
  { args: ["--help-effect=constructor"], error: "Unknown effect constructor" },
  { args: ["--help-effect=__proto__"], error: "Unknown effect __proto__" }
])("diagnoses unsupported or missing effect names ($args)", async ({ args, error }) => {
  const { stdout, stderr, accessInput, context } = await fixture(args);
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr.mock.calls.map(([chunk]) => chunk)).toString()).toBe(`sox: ${error}\n`);
  expect(stdout).not.toHaveBeenCalled();
  expect(accessInput).not.toHaveBeenCalled();
});

it.each(["trim", "speed", "compand"])("bounds %s help output before writing", async name => {
  const { stdout, stderr, accessInput, context } = await fixture(["--help-effect", name]);
  expect(await createSoxCommand({ limits: { maxOutputBytes: 1 } }).execute(context)).toEqual({ exitCode: 1 });
  expect(Buffer.concat(stderr.mock.calls.map(([chunk]) => chunk)).toString()).toContain("Output byte limit exceeded");
  expect(stdout).not.toHaveBeenCalled();
  expect(accessInput).not.toHaveBeenCalled();
});

it.each(["speed", "all"])("cancels blocked %s help without waiting for stdout", async name => {
  const { stdout, stderr, accessInput, context } = await fixture(["--help-effect", name]);
  const controller = new AbortController();
  const reason = new Error("stop effect help");
  let release!: () => void;
  stdout.mockImplementation(() => new Promise<void>((resolve) => { release = resolve; }));
  const fulfilled = vi.fn(), rejected = vi.fn();
  const execution = Promise.resolve(createSoxCommand().execute(Object.create(context, { signal: { value: controller.signal } }))).then(fulfilled, rejected);
  try {
    await setImmediate();
    expect(stdout).toHaveBeenCalledOnce();
    expect(fulfilled).not.toHaveBeenCalled();
    controller.abort(reason);
    await setImmediate();
    expect(rejected).toHaveBeenCalledExactlyOnceWith(reason);
    expect(stderr).not.toHaveBeenCalled();
    expect(accessInput).not.toHaveBeenCalled();
  } finally {
    release?.();
    await execution;
  }
});

it("preserves ordinary help and PCM copy", async () => {
  const { fs, samples, stdout, stderr, context } = await fixture(["--help"]);
  const command = createSoxCommand();
  expect(await command.execute(context)).toEqual({ exitCode: 0 });
  expect(Buffer.concat(stdout.mock.calls.map(([chunk]) => chunk)).toString()).toContain("Usage: sox");
  expect(await command.execute(Object.create(context, {
    args: { value: ["in.wav", "out.wav"] }, fs: { value: fs },
    stdin: { value: (async function* () {})() }
  }))).toEqual({ exitCode: 0 });
  const output = await readFuseFile(fs, "/out.wav");
  expect(decodePcm(output).channels).toEqual([samples]);
  expect(parseAudio(output).streams[0]).toMatchObject({
    codec: "pcm", sampleRate: 8, channels: 1, bitsPerSample: 16, samples: 4
  });
  expect(stderr).not.toHaveBeenCalled();
});
