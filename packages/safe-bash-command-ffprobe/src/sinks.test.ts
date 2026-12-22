import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

async function run(args: string[], signal = new AbortController().signal, checkBudget?: () => void) {
  const fs = createMemoryFuseFileSystem();
  const input = Uint8Array.from({ length: 192 }, (_, i) => i % 96);
  await writeFuseFile(fs, "/in", input);
  let stdout = "", stderr = "";
  try {
    const result = await createFfprobeCommand({
      limits: { maxOutputBytes: 1, maxMemoryBytes: 1, maxCpuMs: 2000 }
    }).execute({
      command: "ffprobe", args, fs, cwd: "/", env: {}, signal,
      ...(checkBudget ? { checkBudget } : {}),
      stdin: (async function* () { yield new Uint8Array(); throw new Error("sinks consumed stdin"); })(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(await readFuseDirectory(fs, "/")).toEqual([
      { name: new TextEncoder().encode("in"), type: "file", nextOffset: 1n }
    ]);
    expect(await readFuseFile(fs, "/in")).toEqual(input);
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

it("lists no lavfi sinks without reading or changing media", async () => {
  // Recorded FFmpeg 7.0.2 result: lavfi is input-only.
  expect(await run(["-hide_banner", "-sinks", "lavfi"])).toEqual({ exitCode: 0, stdout: "", stderr: "" });
});

it("lists no lavfi sinks synchronously", () => {
  expect(evalSyncFfprobe(undefined, ["-hide_banner", "-sinks", "lavfi"], () => {
    throw new Error("sinks read input");
  })).toBe("");
});

for (const args of [["-sinks"], ["-sinks", "unsupported-device"], ["-madeup", "-sinks", "lavfi"]]) {
  it(`rejects invalid sink arguments: ${args.join(" ")}`, async () => {
    const result = await run(args);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).not.toBe("");
    expect(evalSyncFfprobe(undefined, args)).toBeUndefined();
  });
}

it("preserves cancellation for sink listing", async () => {
  const reason = new Error("cancel sink listing");
  await expect(run(["-sinks", "lavfi"], AbortSignal.abort(reason))).rejects.toBe(reason);
});

it("preserves the parent CPU budget for sink listing", async () => {
  const reason = new Error("CPU budget exhausted");
  await expect(run(["-sinks", "lavfi"], undefined, () => { throw reason; })).rejects.toBe(reason);
});
