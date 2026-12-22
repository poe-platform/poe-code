import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import reference from "./compand-zero-reference.json" with { type: "json" };

async function run(fixture: typeof reference[number], args = fixture.args, limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = Buffer.from(fixture.inputHex, "hex");
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    command: "sox", args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () {
      const sizes = [1, 3, 7, 13];
      for (let offset = 0, chunk = 0; offset < input.length; chunk++) {
        const size = sizes[chunk % sizes.length]!;
        yield input.subarray(offset, offset + size);
        offset += size;
      }
    })(),
    stdout: { write: async bytes => { stdout.push(bytes.slice()); } },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext);
  return { exitCode: result.exitCode, stderr: Buffer.concat(stderr).toString(),
    hex: Buffer.concat(stdout).toString("hex") };
}

// Recorded SoX 14.4.2 PCM16 output; no native subprocess is needed.
it.each(reference)("starts the compand envelope at zero: $name", async fixture => {
  expect(await run(fixture)).toEqual({ exitCode: 0, stderr: "", hex: fixture.hex });
  const finite = [...fixture.args];
  finite[finite.length - 2] = "-9999";
  expect(await run(fixture, finite)).toEqual({ exitCode: 0, stderr: "", hex: fixture.hex });
});

it.each(["1", "inf", "+inf", "NaN", "-infjunk"])("rejects invalid initial volume %s", async initial => {
  const fixture = reference[0]!;
  const args = [...fixture.args];
  args[args.length - 2] = initial;
  const result = await run(fixture, args);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("Invalid");
  expect(result.hex).toBe("");
});

it.each([
  { offset: 5, value: "-inf,0.015", label: "attack/decay" },
  { offset: 3, value: "-inf", label: "compand gain" },
  { offset: 1, value: "-inf", label: "delay" }
])("keeps $label finite", async ({ offset, value, label }) => {
  const fixture = reference[0]!;
  const args = [...fixture.args];
  args[args.length - offset] = value;
  expect(await run(fixture, args)).toEqual({ exitCode: 1,
    stderr: `sox: Invalid ${label}: -inf\n`, hex: "" });
});

it.each([
  { maxSamples: 100, error: "Audio sample limit exceeded" },
  { maxWorkSamples: 200, error: "Audio work limit exceeded" }
])("retains compand limits: $error", async ({ error, ...limits }) => {
  const fixture = reference[2]!; // Delay longer than the input.
  const result = await run(fixture, fixture.args, limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(result.hex).toBe("");
});
