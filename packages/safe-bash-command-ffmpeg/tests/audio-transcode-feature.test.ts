import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfmpegCommand } from "../src/index.js";
import * as expressions from "../src/filter-expression.js";

const input = Buffer.from([0, 32, 0, 32, 0, 32, 0, 32]);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function run(audioTranscode: boolean | undefined, args: string[] = ["-af", "volume=0.5"]) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.raw", input);
  await writeFuseFile(fs, "/out.raw", Buffer.from("KEEP"));
  const writes = vi.spyOn(fs, "write");
  const filterEvaluations = vi.spyOn(expressions, "parseFilterExpression");
  let pcmAllocations = 0;
  for (const name of ["Float32Array", "Float64Array"] as const) {
    vi.stubGlobal(name, new Proxy(globalThis[name], {
      construct(target, args) { pcmAllocations++; return Reflect.construct(target, args); }
    }));
  }
  let stderr = "";
  try {
    const result = await createFfmpegCommand({
      features: audioTranscode === undefined ? {} : { audioTranscode },
      limits: { maxInputBytes: 8, maxOutputBytes: 64, maxSamplesPerTrack: 4, maxMemoryBytes: 65536, maxCpuMs: 1000 }
    }).execute({
      command: "ffmpeg", ...createCommandArguments([
        "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in.raw", ...args, "-f", "s16le", "/out.raw"
      ]),
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { ...result, stderr, output: Buffer.from(await readFuseFile(fs, "/out.raw")),
      writes: writes.mock.calls.length, filterEvaluations: filterEvaluations.mock.calls.length, pcmAllocations };
  } finally { await fs.destroy(); }
}

it("rejects disabled audio transcoding before PCM allocation, filter evaluation, or output writes", async () => {
  const result = await run(false);
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr).toContain("Audio transcoding is disabled by consumer feature configuration");
  expect(result.output.toString()).toBe("KEEP");
  expect(result).toMatchObject({ writes: 0, filterEvaluations: 0, pcmAllocations: 0 });
});

for (const feature of [true, undefined]) {
  it(`filters all four PCM samples with audioTranscode=${feature}`, async () => {
    const result = await run(feature);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.output).toEqual(Buffer.from([0, 16, 0, 16, 0, 16, 0, 16]));
    expect(result.writes).toBeGreaterThan(0);
    expect(result.filterEvaluations).toBeGreaterThan(0);
    expect(result.pcmAllocations).toBeGreaterThan(0);
  });
}

for (const args of [[], ["-ar", "4000"], ["-filter_complex", "[0:a]volume=0.5[a]", "-map", "[a]"]]) {
  it(`rejects disabled audio conversion with ${args.join(" ") || "the default codec"}`, async () => {
    const result = await run(false, args);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("Audio transcoding is disabled by consumer feature configuration");
    expect(result.output.toString()).toBe("KEEP");
    expect(result).toMatchObject({ writes: 0, filterEvaluations: 0, pcmAllocations: 0 });
  });
}

for (const args of [["-c:a", "copy"], ["-c", "copy"]]) {
  it(`retains stream copy with audio transcoding disabled and ${args.join(" ")}`, async () => {
    const result = await run(false, args);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.output).toEqual(input);
    expect(result).toMatchObject({ filterEvaluations: 0, pcmAllocations: 0 });
  });
}
