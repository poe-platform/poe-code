import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxCommandsOptions } from "./index.js";

// SoX 14.4.2 stat.c: interleaved 4096-sample blocks, unwindowed powers,
// float input/output, bins 0..2047. These are the original steps.wav samples.
const steps = [[.25, 0, -.25, .125], [.5, -.25, .25, -.125]];
const sentinel = Uint8Array.of(1, 2, 3);

async function fixture(channels = steps, stdin = false) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8000, channels: channels.map(c => Float64Array.from(c)) }, { bitsPerSample: 16 });
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", sentinel);
  const stdout = vi.fn(async (_bytes: Uint8Array) => {});
  const stderr = vi.fn(async (_bytes: Uint8Array) => {});
  const context: CommandContext = {
    command: "sox", args: [...(stdin ? ["-t", "wav", "-"] : ["in.wav"]),
      "-b", "32", "-e", "signed-integer", "out.wav", "stat", "-freq"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () { if (stdin) { yield input.subarray(0, 27); yield input.subarray(27); } })(),
    stdout: { write: stdout }, stderr: { write: stderr }
  };
  return { context, input, stdout, stderr, report: () => Buffer.concat(stderr.mock.calls.map(c => c[0])).toString() };
}

it.each([false, true])("reports the padded stereo spectrum before ordinary statistics (stdin=%s)", async stdin => {
  const f = await fixture(steps, stdin);
  expect(await createSoxCommand().execute(f.context)).toEqual({ exitCode: 0 });
  const lines = f.report().split("\n");
  for (const [bin, power] of [[0, "0.250000"], [1, "0.250001"], [256, "0.300297"],
    [512, "0.586818"], [1024, "1.281250"], [2047, "0.062502"]] as const)
    expect(lines[bin]).toBe(`${(bin * 8000 / 4096).toFixed(6)}  ${power}`);
  expect(lines[2048]).toBe("Samples read:                 8");
  const output = decodePcm(await readFuseFile(f.context.fs, "/out.wav"));
  expect(output).toEqual(decodePcm(f.input));
  const control = await fixture();
  expect(await createSoxCommand().execute({ ...control.context, args: control.context.args.slice(0, -1) })).toEqual({ exitCode: 0 });
  expect(lines.slice(2048).join("\n")).toBe(control.report());
});

it.each([0, 4, 4096, 4097])("emits exactly one zero spectrum per nonempty block for %i samples", async frames => {
  const f = await fixture([Array<number>(frames).fill(0)]);
  expect(await createSoxCommand().execute(f.context)).toEqual({ exitCode: 0 });
  const lines = f.report().split("\n");
  const bins = Math.ceil(frames / 4096) * 2048;
  for (let i = 0; i < bins; i++)
    expect(lines[i]).toBe(`${((i % 2048) * 8000 / 4096).toFixed(6)}  0.000000`);
  expect(lines[bins]).toContain("Samples read:");
});

it("clears the previous transform before padding the final nonzero block", async () => {
  const samples = Array<number>(4097).fill(0);
  samples[0] = .25;
  samples[4096] = .5;
  const f = await fixture([samples]);
  expect(await createSoxCommand().execute(f.context)).toEqual({ exitCode: 0 });
  const lines = f.report().split("\n");
  for (const bin of [0, 1, 1024, 2047]) {
    const frequency = (bin * 8000 / 4096).toFixed(6);
    expect(lines[bin]).toBe(`${frequency}  0.062500`);
    expect(lines[2048 + bin]).toBe(`${frequency}  0.250000`);
  }
  expect(decodePcm(await readFuseFile(f.context.fs, "/out.wav"))).toEqual(decodePcm(f.input));
});

it("keeps spectra independent of summary scaling and retains volume-only output", async () => {
  const f = await fixture([[.25]]);
  expect(await createSoxCommand().execute({ ...f.context, args: [...f.context.args, "-s", "1", "-v"] })).toEqual({ exitCode: 0 });
  const lines = f.report().split("\n");
  expect(lines[0]).toBe("0.000000  0.062500");
  expect(lines[2047]).toBe("3998.046875  0.062500");
  expect(lines.slice(2048)).toEqual(["4.000", ""]);
});

it("shares the exact report and audio output cap across repeated spectra", async () => {
  const allowed = await fixture();
  const args = [...allowed.context.args, "stat", "-freq"];
  expect(await createSoxCommand().execute({ ...allowed.context, args })).toEqual({ exitCode: 0 });
  const size = Buffer.byteLength(allowed.report()) + (await readFuseFile(allowed.context.fs, "/out.wav")).length;
  for (const maximum of [1000, size - 1, size]) {
    const f = await fixture();
    const result = await createSoxCommand({ limits: { maxOutputBytes: maximum } }).execute({ ...f.context, args });
    expect(result.exitCode).toBe(maximum === size ? 0 : 1);
    if (maximum !== size) {
      expect(f.report()).toBe("sox: Output byte limit exceeded\n");
      expect(await readFuseFile(f.context.fs, "/out.wav")).toEqual(sentinel);
      expect(f.stdout).not.toHaveBeenCalled();
    }
  }
});

it.each([
  { limits: { maxWorkSamples: 1000 }, error: "Audio work limit exceeded" },
  { limits: { maxSamples: 7 }, error: "Audio sample limit exceeded" }
] satisfies (SoxCommandsOptions & { error: string })[])("rejects exhausted processing budgets: $error", async ({ error, ...options }) => {
  const f = await fixture();
  expect(await createSoxCommand(options).execute(f.context)).toEqual({ exitCode: 1 });
  expect(f.report()).toContain(error);
  expect(await readFuseFile(f.context.fs, "/out.wav")).toEqual(sentinel);
});

it.each(["scratch", "report", "owner", "abort", "success"])("releases spectrum storage after %s", async mode => {
  const f = await fixture();
  const controller = new AbortController();
  const reason = new Error("stop spectrum");
  let live = 0, scratch = false, checks = 0;
  const execution = createSoxCommand().execute({
    ...f.context, signal: controller.signal,
    memoryBudget: { reserve(bytes) {
      if (bytes === 4096 * 8 * 2) {
        scratch = true;
        if (mode === "scratch") throw reason;
      } else if (scratch && bytes !== 8192 && mode === "report") throw reason;
      live += bytes;
      return () => { live -= bytes; };
    } },
    checkBudget() {
      if (scratch && ++checks === 3) {
        if (mode === "owner") throw reason;
        if (mode === "abort") controller.abort(reason);
      }
    }
  });
  if (mode === "owner" || mode === "abort") await expect(execution).rejects.toBe(reason);
  else expect(await execution).toEqual({ exitCode: mode === "success" ? 0 : 1 });
  expect(scratch).toBe(true);
  expect(live).toBe(0);
  if (mode !== "success") {
    expect(await readFuseFile(f.context.fs, "/out.wav")).toEqual(sentinel);
    expect(f.stdout).not.toHaveBeenCalled();
    expect(f.report()).not.toContain("0.000000  ");
  }
});
