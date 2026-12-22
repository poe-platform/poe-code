import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { remixMatrix } from "./selection.js";
import fixture from "./remix-flags-fixture.json" with { type: "json" };

async function run(channels: number, inputHex: string, effects: string[], limits?: Partial<SoxLimits>) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = Buffer.from(inputHex, "hex");
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const format = ["-t", "raw", "-L", "-e", "signed-integer", "-b", "32"];
  const result = await createSoxCommand(limits ? { limits } : {}).execute({
    command: "sox",
    args: ["-D", ...format, "-r", "8000", "-c", String(channels), "-", ...format, "-", ...effects],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {
      for (let offset = 0; offset < input.length; offset += 7) yield input.subarray(offset, offset + 7);
    })(),
    stdout: { write: async bytes => { stdout.push(bytes.slice()); } },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext);
  return { exitCode: result.exitCode, hex: Buffer.concat(stdout).toString("hex"), stderr: Buffer.concat(stderr).toString() };
}

// Three-frame excerpts of SoX 14.4.2 PCM32 stdin/stdout recordings.
it.each(fixture.recordings.flatMap(recording => [
  ["-ap"], ["-mp"], ["-pa"], ["-pm"], ["-p", "-a"], ["-p", "-m"], ["-m", "-m"], ["-a", "-a"]
].map(flags => ({ ...recording, flags }))))
("rejects $flags with $channels input channels and no audio", async ({ channels, inputHex, flags }) => {
  const result = await run(channels, inputHex, ["remix", ...flags, "1,3", "2,4", "0"]);
  expect(result.exitCode).toBe(1);
  expect(result.hex).toBe("");
  expect(result.stderr).toContain("sox: Invalid");
});

it.each(fixture.recordings)("retains a second -p as an all-input output with $channels channels",
  async ({ channels, inputHex, expectedHex }) => {
    expect(await run(channels, inputHex, ["remix", "-p", "-p", "1,3", "2,4", "0"]))
      .toEqual({ exitCode: 0, hex: expectedHex, stderr: "" });
  });

it.each(fixture.controls)("preserves ordered mode flags in $effects", async ({ effects, inputHex, expectedHex }) => {
  expect(await run(4, inputHex, effects)).toEqual({ exitCode: 0, hex: expectedHex, stderr: "" });
});

it("consumes -m, -a, and -p once in that order", async () => {
  const { effects, inputHex, expectedHex } = fixture.controls[1]!;
  expect(await run(4, inputHex, ["remix", "-m", ...effects.slice(1)]))
    .toEqual({ exitCode: 0, hex: expectedHex, stderr: "" });
  const reversed = await run(4, inputHex, ["remix", "-a", "-m", "1"]);
  expect(reversed.exitCode).toBe(1);
  expect(reversed.hex).toBe("");
  expect(reversed.stderr).toContain("sox: Invalid");
});

it("counts the second -p against the output channel limit", () => {
  expect(() => remixMatrix(4, ["-p", "-p", ...Array<string>(64).fill("1")], () => {
    throw new Error("Admission must not run for more than 64 channels");
  })).toThrow("Invalid remix output channels");
});

it.each([
  { limits: { maxSamples: 12 }, error: "Audio sample limit exceeded" },
  { limits: { maxWorkSamples: 125 }, error: "Audio work limit exceeded" }
])("charges the second -p output against $limits", async ({ limits, error }) => {
  const { channels, inputHex } = fixture.recordings[0]!;
  expect((await run(channels, inputHex, ["remix", "-p", "1", "2", "3", "4"], limits)).exitCode).toBe(0);
  const result = await run(channels, inputHex, ["remix", "-p", "-p", "1", "2", "3", "4"], limits);
  expect(result.exitCode).toBe(1);
  expect(result.hex).toBe("");
  expect(result.stderr).toContain(error);
});
