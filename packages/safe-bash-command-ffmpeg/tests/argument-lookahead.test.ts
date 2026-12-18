import { afterEach, expect, it, vi } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { parseWav } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import * as commandArguments from "safe-bash-contracts/command";
import { createFfmpegCommand, evalSyncFfmpeg } from "../src/index.js";

vi.mock("safe-bash-contracts/command", async importOriginal => {
  const actual = await importOriginal<typeof commandArguments>();
  return { ...actual, getCommandArguments: vi.fn(actual.getCommandArguments) };
});
const { getCommandArguments } = await vi.importActual<typeof commandArguments>("safe-bash-contracts/command");
afterEach(() => vi.restoreAllMocks());

function observeArguments(values: string[], onRead?: () => void) {
  let reads = 0;
  const args = new Proxy(values, {
    get(target, key, receiver) {
      if (typeof key === "string" && Number.isInteger(Number(key))) {
        reads++;
        onRead?.();
      }
      return Reflect.get(target, key, receiver);
    }
  });
  // Instrument the admitted argv, after the real ownership validation/copy.
  vi.mocked(commandArguments.getCommandArguments).mockClear().mockImplementation(context =>
    Object.create(getCommandArguments(context), { args: { value: args } }));
  return { args, reads: () => reads };
}

for (const mode of ["sync", "async"]) {
  for (const count of [8, 16, 32]) {
    it(`${mode} visits argv linearly for ${count} input seek options and preserves the final seek`, async () => {
      const samples = Float64Array.from({ length: 1024 }, (_, index) => index / 32768);
      const input = encodeWav({ sampleRate: 8000, channels: [samples] });
      const values = [...Array.from({ length: count }, () => ["-ss", "0"]).flat(),
        "-ss", "0.064", "-i", "/in.wav", "-c:a", "copy", "-f", "wav", "/out.wav"];
      const observed = observeArguments(values);
      const output: Uint8Array[] = [];
      if (mode === "sync") {
        expect(evalSyncFfmpeg(observed.args, undefined, path => path === "/in.wav" ? input : undefined,
          (_path, bytes) => { output.push(bytes); return true; })).toBeDefined();
      } else {
        const fs = createMemoryFuseFileSystem();
        let diagnostic = "";
        try {
          await writeFuseFile(fs, "/in.wav", input);
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg", args: values, cwd: "/", env: {}, fs,
            signal: new AbortController().signal,
            stdin: (async function* () { yield input; })(),
            stdout: { async write(bytes) { output.push(bytes); } },
            stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
          });
          expect(result.exitCode, diagnostic).toBe(0);
          output.push(await readFuseFile(fs, "/out.wav"));
        } finally { await fs.destroy(); }
      }
      const audio = parseWav(Buffer.concat(output)).tracks[0]!.decodedAudio!;
      expect(Array.from(audio.channelData[0]!)).toEqual(Array.from(samples.slice(512)));
      expect(observed.reads()).toBeLessThanOrEqual(values.length * 4);
    });
  }
}

for (const stage of ["before admission", "lookahead", "options"] as const) {
  it(`stops cancelled argument work during ${stage}`, async () => {
    const controller = new AbortController();
    const reason = new Error("cancel argument parsing");
    const values = Array<string>(4096).fill("-y");
    if (stage === "options") values.push("-i", "pipe:0");
    const observed = observeArguments(values, () => {
      if (stage !== "before admission" && observed.reads() === 1) queueMicrotask(() => controller.abort(reason));
    });
    if (stage === "before admission") controller.abort(reason);
    const fs = createMemoryFuseFileSystem();
    try {
      await expect(createFfmpegCommand().execute({
        command: "ffmpeg", args: values, cwd: "/", env: {}, fs, signal: controller.signal,
        stdin: { [Symbol.asyncIterator]() { throw new Error("unexpected input read"); } },
        stdout: { async write() { throw new Error("unexpected output write"); } },
        stderr: { async write() {} }
      })).rejects.toBe(reason);
      if (stage === "before admission") expect(commandArguments.getCommandArguments).not.toHaveBeenCalled();
      expect(observed.reads()).toBeLessThanOrEqual(stage === "before admission" ? 0 : 2048);
    } finally { await fs.destroy(); }
  });
}

for (const stage of ["lookahead", "options"]) it(`enforces the existing CPU budget during ${stage}`, async () => {
  let now = 0;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const values = Array<string>(4096).fill("-y");
  if (stage === "options") values.push("-i", "pipe:0");
  const observed = observeArguments(values, () => { now = 10; });
  const fs = createMemoryFuseFileSystem();
  try {
    await expect(createFfmpegCommand({ limits: { maxCpuMs: 1 } }).execute({
      command: "ffmpeg", args: values, cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
    })).rejects.toMatchObject({ limitName: "maxCpuMs" });
    expect(observed.reads()).toBeLessThanOrEqual(2048);
  } finally { await fs.destroy(); }
});
