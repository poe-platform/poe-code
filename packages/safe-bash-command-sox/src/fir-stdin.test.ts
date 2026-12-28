import { describe, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import reference from "./fir-file-reference.json" with { type: "json" };

async function fixture(operand: string[], text = "0.25\n0.50\n0.25\n", width = 1, channels = 1) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8000, channels: Array.from({ length: channels }, () =>
    Float64Array.from([0, 0, 8000, 0, 0, 0, 0, 0], sample => sample / 32768)) }, { bitsPerSample: 16 });
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/output.wav", previous);
  const stderr: Uint8Array[] = [];
  const bytes = new TextEncoder().encode(text);
  const releases: ReturnType<typeof vi.fn>[] = [];
  const reserve = vi.fn(() => { const release = vi.fn(); releases.push(release); return release; });
  onTestFinished(() => { for (const release of releases) expect(release).toHaveBeenCalledOnce(); });
  const context: CommandContext = {
    command: "sox", args: ["-D", "in.wav", "output.wav", "fir", ...operand],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {
      // Reuse borrowed storage to catch retention across iterator advances.
      const chunk = new Uint8Array(width);
      for (let offset = 0; offset < bytes.length; offset += width) {
        const part = bytes.subarray(offset, offset + width);
        chunk.set(part);
        yield chunk.subarray(0, part.length);
        chunk.fill(0);
      }
    })(),
    stdout: { write: async () => {} },
    stderr: { write: async chunk => { stderr.push(chunk.slice()); } },
    memoryBudget: { reserve }
  };
  return { context, input, previous, stderr, bytes, reserve };
}

describe.each([{ operand: [] }, { operand: ["-"] }])("stdin FIR $operand", ({ operand }) => {
  for (const channels of [1, 2]) for (const width of [1, 71]) for (const trim of [false, true]) {
    it(`matches native samples with ${channels} channels, chunks of ${width}, trim=${trim}`, async () => {
      const f = await fixture(operand, undefined, width, channels);
      // A following effect also terminates the omitted operand.
      const check = vi.fn();
      const result = await createSoxCommand().execute({ ...f.context,
        args: ["-D", "in.wav", "output.wav", ...(trim ? ["trim", "0", "8s"] : []), "fir", ...operand, "vol", "1"],
        inputBudget: { maxBytes: f.input.length + f.bytes.length, check }
      });
      expect(result.exitCode, Buffer.concat(f.stderr).toString()).toBe(0);
      expect(decodePcm(await readFuseFile(f.context.fs, "/output.wav"))).toEqual({
        sampleRate: 8000, channels: Array.from({ length: channels }, () =>
          Float64Array.from(reference.cases[2]!.expected, sample => sample / 32768))
      });
      expect(check).toHaveBeenLastCalledWith(f.input.length + f.bytes.length);
      expect(f.reserve).toHaveBeenCalledWith(3 * 8);
      expect(await readFuseFile(f.context.fs, "/in.wav")).toEqual(f.input);
    });
  }

  it.each([
    { limits: { maxInputBytes: 72 }, error: "Input byte limit" },
    { limits: { maxFiles: 1 }, error: "file limit" },
    { limits: { maxWorkSamples: 40 }, error: "work limit" },
    { limits: { maxSamples: 8 }, text: "0\n".repeat(9), error: "sample limit" },
    { limits: { maxOutputBytes: 59 }, error: "Output byte limit" }
  ])("preserves output on $error", async ({ limits, text, error }) => {
    const f = await fixture(operand, text);
    expect(await createSoxCommand({ limits }).execute(f.context)).toEqual({ exitCode: 1 });
    expect(Buffer.concat(f.stderr).toString()).toContain(error);
    expect(await readFuseFile(f.context.fs, "/output.wav")).toEqual(f.previous);
  });

  it("stops reading at the byte limit and closes the producer", async () => {
    const f = await fixture(operand);
    const closed = vi.fn(), extra = vi.fn();
    const stdin = (async function* () {
      try { yield f.bytes; extra(); yield f.bytes; } finally { closed(); }
    })();
    expect(await createSoxCommand({ limits: { maxInputBytes: f.input.length + f.bytes.length - 1 } })
      .execute({ ...f.context, stdin })).toEqual({ exitCode: 1 });
    expect(extra).not.toHaveBeenCalled();
    expect(closed).toHaveBeenCalledOnce();
    expect(await readFuseFile(f.context.fs, "/output.wav")).toEqual(f.previous);
  });

  it("preserves output when parsed tap memory is rejected", async () => {
    const f = await fixture(operand);
    const reserve = f.context.memoryBudget!.reserve;
    expect(await createSoxCommand().execute({ ...f.context, memoryBudget: { reserve(bytes) {
      if (bytes === 3 * 8) throw new Error("tap memory exhausted");
      return reserve(bytes);
    } } })).toEqual({ exitCode: 1 });
    expect(Buffer.concat(f.stderr).toString()).toContain("tap memory exhausted");
    expect(await readFuseFile(f.context.fs, "/output.wav")).toEqual(f.previous);
  });

  it("honors cancellation during reads and closes the producer", async () => {
    const f = await fixture(operand);
    const controller = new AbortController(), closed = vi.fn();
    const reason = new Error("cancel coefficients");
    const stdin = (async function* () {
      try { yield f.bytes.subarray(0, 1); controller.abort(reason); yield f.bytes.subarray(1); }
      finally { closed(); }
    })();
    await expect(createSoxCommand().execute({ ...f.context, stdin, signal: controller.signal })).rejects.toBe(reason);
    expect(closed).toHaveBeenCalledOnce();
    expect(await readFuseFile(f.context.fs, "/output.wav")).toEqual(f.previous);
  });

  it("rejects stdin already used for audio", async () => {
    const f = await fixture(operand);
    expect(await createSoxCommand().execute({ ...f.context,
      args: ["-D", "-t", "wav", "-", "output.wav", "fir", ...operand],
      stdin: (async function* () { yield f.input; })()
    })).toEqual({ exitCode: 1 });
    expect(Buffer.concat(f.stderr).toString()).toContain("stdin already in use");
    expect(await readFuseFile(f.context.fs, "/output.wav")).toEqual(f.previous);
  });
});
