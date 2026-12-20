import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixture from "./fixtures/wav-max-size.json" with { type: "json" };

const bytes = Buffer.from(fixture.inputHex, "hex");

it.each([
  ...fixture.cases,
  { value: "2*0.5K", output: fixture.cases[0]!.output },
  { value: "1024", output: fixture.cases[1]!.output },
  { value: "1k", output: fixture.cases[0]!.output },
  { value: "0.001M", output: fixture.cases[0]!.output },
  { value: "0.000001G", output: fixture.cases[0]!.output },
  { value: "0.0009765625Mi", output: fixture.cases[1]!.output }
])("matches WAV packets for -max_size $value", async ({ value, output }) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", bytes);
  const args = ["-v", "error", "-f", "wav", "-max_size", value,
    "-show_entries", "packet=pts,duration,pos,size", "-of", "json", "/in.wav"];
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand({ limits: fixture.limits }).execute({
    command: "ffprobe", ...createCommandArguments(args),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  expect(JSON.parse(stdout)).toEqual(output);
});

it.each(["invalid", "1KiBbad", "1kiwi", "K", "Ki", "", " ", "-1K", "2Gi", "2147483.648K", "0.0001K"])(
  "rejects invalid -max_size %j", async value => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(["-max_size", value, "/in.wav"]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toContain("-max_size requires an integer from 0 to 2147483647");
  }
);

it("shares suffix parsing with synchronous probing", () => {
  const args = ["-f", "wav", "-max_size", "1K", "-show_entries", "packet=pts,duration,pos,size", "-of", "json", "/in.wav"];
  expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(fixture.cases[0]!.output);
  args[3] = "invalid";
  expect(evalSyncFfprobe(undefined, args, () => bytes)).toBeUndefined();
});

it.each(["cancel", "maxMemoryBytes", "maxCpuMs"])("preserves %s with a WAV size suffix", async failure => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", bytes);
  const controller = new AbortController(), cancelled = new Error("cancelled WAV probe");
  let now = 1000, stderr = "";
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  onTestFinished(() => clock.mockRestore());
  const read = fs.read.bind(fs);
  vi.spyOn(fs, "read").mockImplementation((...args) => {
    if (failure === "cancel") controller.abort(cancelled);
    if (failure === "maxCpuMs") now += 3;
    return read(...args);
  });
  const result = createFfprobeCommand({ limits: {
    ...fixture.limits, maxCpuMs: 2, maxMemoryBytes: failure === "maxMemoryBytes" ? 1 : fixture.limits.maxMemoryBytes
  } }).execute({
    command: "ffprobe", ...createCommandArguments(["-f", "wav", "-max_size", "1Ki", "-show_packets", "/in.wav"]),
    cwd: "/", env: {}, fs, signal: controller.signal,
    stdin: (async function* () {})(),
    stdout: { async write() { throw new Error("Unexpected output"); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  if (failure === "cancel") await expect(result).rejects.toBe(cancelled);
  else {
    expect((await result).exitCode).toBe(1);
    expect(stderr).toContain(failure);
  }
});

it("keeps hexadecimal digits distinct from size suffixes", () => {
  const args = ["-f", "wav", "-max_size", "30", "-show_entries", "packet=pts,duration,pos,size", "-of", "json", "/in.wav"];
  const expected = JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!);
  expect(expected.packets[0].size).toBe("30");
  args[3] = "0x1E";
  expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
});
