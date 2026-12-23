import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import reference from "./plot-gnuplot-reference.json" with { type: "json" };

async function fixture(args = ["--plot", "gnuplot", "in.wav", "-n", "lowpass", "1000"]) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", Buffer.from(reference.inputHex, "hex"));
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/out.wav", previous);
  const stdout = vi.fn(async (_bytes: Uint8Array) => {});
  const stderr = vi.fn(async (_bytes: Uint8Array) => {});
  const context = {
    args, cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: stdout }, stderr: { write: stderr }
  } as unknown as CommandContext;
  return { context, stdout, stderr, previous };
}

it.each(reference.cases)("emits the recorded $effect gnuplot report", async (recorded) => {
  for (const options of [["--plot", "gnuplot"], ["--plot=gnuplot"]]) {
    const { context, stdout, stderr } = await fixture(["-D", ...options, "in.wav", "-n", ...recorded.effect.split(" ")]);
    expect(await createSoxCommand().execute(context)).toEqual({ exitCode: recorded.status });
    expect(stderr).not.toHaveBeenCalled();
    expect(recorded.stderr).toBe("");
    expect(stdout).toHaveBeenCalledOnce();
    const actual = new TextDecoder().decode(stdout.mock.calls[0]![0]).split("\n");
    const expected = recorded.stdout.split("\n");
    // libm and JS can differ in the last printed coefficient digits. Compare
    // their numeric values, retaining an exact comparison for all other text.
    const coefficients = actual[5]!.split("; ");
    expect(coefficients).toHaveLength(5);
    expected[5]!.split("; ").forEach((coefficient, index) => {
      const [name, value] = coefficient.split("=");
      const [actualName, actualValue] = coefficients[index]!.split("=");
      expect(actualName).toBe(name);
      expect(Number(actualValue)).toBeCloseTo(Number(value), 14);
      const [mantissa, exponent] = actualValue!.split("e");
      expect(mantissa!.split(".")[1]).toHaveLength(15);
      expect(exponent!.slice(1)).toHaveLength(2);
    });
    actual[5] = expected[5]!;
    expect(actual).toEqual(expected);
  }
});

it("lets a later off option restore ordinary filtering", async () => {
  const { context, stdout, stderr } = await fixture([
    "--plot=gnuplot", "--plot=off", "in.wav", "out.wav", "lowpass", "1000"
  ]);
  const command = createSoxCommand();
  expect(await command.execute(context)).toEqual({ exitCode: 0 });
  const filtered = await readFuseFile(context.fs, "/out.wav");
  expect(await command.execute({ ...context, args: ["in.wav", "out.wav", "lowpass", "1000"] }))
    .toEqual({ exitCode: 0 });
  expect(await readFuseFile(context.fs, "/out.wav")).toEqual(filtered);
  expect(stdout).not.toHaveBeenCalled();
  expect(stderr).not.toHaveBeenCalled();
});

it("normalizes explicit coefficients and uses the filter's current sample rate", async () => {
  const { context, stdout, stderr } = await fixture([
    "--plot=gnuplot", "in.wav", "-n", "speed", "2", "biquad", "1", "0", "0", "2", "0", "0"
  ]);
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 2 });
  const text = new TextDecoder().decode(stdout.mock.calls[0]![0]);
  expect(text).toContain("Fs=16000\n");
  expect(text).toContain("b0=5.000000000000000e-01; b1=0.000000000000000e+00");
  expect(stderr).not.toHaveBeenCalled();
});

it.each([
  ["lowpass", "4000"], ["equalizer", "1000", "0q", "3"], ["biquad", "1", "0", "0", "0", "0", "0"]
])("rejects invalid plotted filter %j before writing", async (...effect) => {
  const { context, stdout, stderr, previous } = await fixture(["--plot=gnuplot", "in.wav", "out.wav", ...effect]);
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 1 });
  expect(stdout).not.toHaveBeenCalled();
  expect(stderr).toHaveBeenCalledOnce();
  expect(await readFuseFile(context.fs, "/out.wav")).toEqual(previous);
});

it("stops at the first plotted filter without writing audio or later effects", async () => {
  const { context, stdout, stderr, previous } = await fixture([
    "--plot=gnuplot", "in.wav", "out.wav", "lowpass", "1000", "highpass", "2000", "noiseprof", "profile"
  ]);
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 2 });
  expect(new TextDecoder().decode(stdout.mock.calls[0]![0])).toContain("SoX effect: lowpass");
  expect(stdout).toHaveBeenCalledOnce();
  expect(stderr).not.toHaveBeenCalled();
  expect(await readFuseFile(context.fs, "/out.wav")).toEqual(previous);
  await expect(readFuseFile(context.fs, "/profile")).rejects.toMatchObject({ code: "ENOENT" });
});

it.each([-1, 0])("checks the complete report byte limit before writing (%i)", async (difference) => {
  const { context, stdout, stderr, previous } = await fixture(["--plot=gnuplot", "in.wav", "out.wav", "lowpass", "1000"]);
  const maxOutputBytes = new TextEncoder().encode(reference.cases[0]!.stdout).length + difference;
  expect(await createSoxCommand({ limits: { maxOutputBytes } }).execute(context))
    .toEqual({ exitCode: difference ? 1 : 2 });
  if (difference) {
    expect(stdout).not.toHaveBeenCalled();
    expect(new TextDecoder().decode(stderr.mock.calls[0]![0])).toContain("Output byte limit exceeded");
  } else {
    expect(stdout).toHaveBeenCalledOnce();
    expect(stderr).not.toHaveBeenCalled();
  }
  expect(await readFuseFile(context.fs, "/out.wav")).toEqual(previous);
});

it("charges report work before emitting it", async () => {
  const { context, stdout, stderr } = await fixture(["-r", "8000", "--plot=gnuplot", "-n", "-n", "lowpass", "1000"]);
  expect(await createSoxCommand({ limits: { maxWorkSamples: 100 } }).execute(context)).toEqual({ exitCode: 1 });
  expect(stdout).not.toHaveBeenCalled();
  expect(new TextDecoder().decode(stderr.mock.calls[0]![0])).toContain("Audio work limit exceeded");
});

it("preserves cancellation before plot output", async () => {
  const { context, stdout, stderr } = await fixture();
  const reason = new Error("cancel plot");
  await expect(createSoxCommand().execute({ ...context, signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  expect(stdout).not.toHaveBeenCalled();
  expect(stderr).not.toHaveBeenCalled();
});
