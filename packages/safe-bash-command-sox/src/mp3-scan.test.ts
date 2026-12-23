import { expect, it, onTestFinished } from "vitest";
import { parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import reference from "./mp3-scan-reference.json" with { type: "json" };

async function run(input: Uint8Array, args: string[], limits: Partial<SoxLimits> = {}, overrides: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.mp3", input);
  let stdout = "", stderr = "";
  const result = await createSoxCommand({ limits }).execute({
    command: "sox", args: ["--i", ...args], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async bytes => { stdout += new TextDecoder().decode(bytes); } },
    stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
    ...overrides
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

it.each(reference.cases)("matches the recorded seekable MP3 scan: $name", async ({ input, outputs }) => {
  const bytes = Buffer.from(input, "base64");
  for (const [flag, expected] of Object.entries(outputs)) {
    const result = await run(bytes, [...(flag ? [flag] : []), "in.mp3"]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    if (flag === "-B") {
      // Significant trailing zeros are covered separately; compare the numeric bitrate.
      expect(parseFloat(result.stdout)).toBe(parseFloat(expected));
      expect(result.stdout.slice(-2)).toBe(expected.slice(-2));
    } else if (!flag) {
      const line = (text: string, key: string) => text.split("\n").find(value => value.startsWith(key))!;
      expect(line(result.stdout, "Duration")).toBe(line(expected, "Duration"));
      expect(parseFloat(line(result.stdout, "Bit Rate").split(":")[1]!))
        .toBe(parseFloat(line(expected, "Bit Rate").split(":")[1]!));
    } else expect(result.stdout).toBe(expected);
  }
});

const short = Buffer.from(reference.cases.find(value => value.name === "mp3-pass51/48000/1/1152")!.input, "base64");

it("keeps shared MPEG frame accounting intact and totals the SoX durations", async () => {
  expect(parseAudio(short).streams[0]).toMatchObject({ samples: 2304, duration: 0.048 });
  expect(await run(short, ["-T", "-s", "in.mp3", "in.mp3"]))
    .toEqual({ exitCode: 0, stdout: "2304.000000\n", stderr: "" });
  expect(await run(short, ["-T", "-D", "in.mp3", "in.mp3"]))
    .toEqual({ exitCode: 0, stdout: "0.048000\n", stderr: "" });
});

it("retains input and output limits for MP3 inspection", async () => {
  const input = await run(short, ["-s", "in.mp3"], { maxInputBytes: short.length - 1 });
  expect(input.exitCode).toBe(1);
  expect(input.stdout).toBe("");
  expect(input.stderr).toContain("EFBIG");
  const output = await run(short, ["-s", "in.mp3"], { maxOutputBytes: 1 });
  expect(output.exitCode).toBe(1);
  expect(output.stdout).toBe("");
  expect(output.stderr).toContain("Output byte limit exceeded");
});

it("releases metadata memory when inspection is cancelled", async () => {
  const controller = new AbortController();
  const reason = new Error("cancelled MP3 inspection");
  let live = 0;
  await expect(run(short, ["-s", "in.mp3"], {}, {
    signal: controller.signal,
    memoryBudget: { reserve(bytes) {
      live += bytes;
      if (bytes > short.length) controller.abort(reason);
      return () => { live -= bytes; };
    } }
  })).rejects.toBe(reason);
  expect(live).toBe(0);
});
