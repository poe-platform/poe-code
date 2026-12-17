import { expect, it, onTestFinished } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

async function run(args: string[], limits: Partial<SoxLimits> = {}, context: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/lists");
  const a = encodeWav({ sampleRate: 8000, channels: [new Float64Array(800)] });
  await writeFuseFile(fs, "/a.wav", a);
  await writeFuseFile(fs, "/b.wav", encodeWav({ sampleRate: 16000, channels: [new Float64Array(800)] }));
  const files = {
    "/bad.wav": "not audio",
    "/lists/main.M3U": "#EXTM3U\r\n ../a.wav # first\r\n nested.pls\r../b.wav\n",
    "/lists/nested.pls": "[playlist]\nNumberOfEntries=1\nFile12\nFile1=../a.wav ; first\nTitle1=ignored\nVersion=2\n",
    "/broken.m3u": "a.wav\nmissing.wav\nb.wav\n",
    "/cycle.m3u": "cycle.m3u\n",
    "/empty.m3u": "# empty\n",
    "/network.m3u": "https://example.com/a.wav\n"
  };
  for (const [path, text] of Object.entries(files))
    await writeFuseFile(fs, path, new TextEncoder().encode(text));
  let stdout = "", stderr = "";
  const events: string[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["--i", ...args], cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { const text = new TextDecoder().decode(bytes); stdout += text; events.push(`out:${text}`); } },
    stderr: { write: async (bytes: Uint8Array) => { const text = new TextDecoder().decode(bytes); stderr += text; events.push(`err:${text}`); } },
    ...context
  } as unknown as CommandContext);
  expect(await readFuseFile(fs, "/a.wav")).toEqual(a);
  for (const [path, text] of Object.entries(files))
    expect(new TextDecoder().decode(await readFuseFile(fs, path))).toBe(text);
  return { exitCode: result.exitCode, stdout, stderr, events };
}

// SoX 14.4.2 src/sox.c: soxi1 reports immediately; soxi sums direct operand errors.
it("keeps successful reports around unreadable and unsupported operands", async () => {
  const result = await run(["-r", "a.wav", "missing.wav", "bad.wav", "b.wav"]);
  expect(result.exitCode).toBe(2);
  expect(result.stdout).toBe("8000\n16000\n");
  expect(result.stderr).toContain("missing.wav");
  expect(result.stderr).toContain("bad.wav");
  expect(result.events).toEqual(["out:8000\n", expect.stringContaining("err:"), expect.stringContaining("err:"), "out:16000\n"]);
});
it("counts quiet failures and totals only successful inputs", async () => {
  expect(await run(["-V0", "-TD", "missing.wav", "a.wav", "bad.wav", "b.wav"]))
    .toMatchObject({ exitCode: 2, stdout: "0.150000\n", stderr: "" });
  expect(await run(["-V0", "-Ts", "missing.wav", "bad.wav"]))
    .toMatchObject({ exitCode: 2, stdout: "0.000000\n", stderr: "" });
});
it("counts successful files in the full-report total", async () => {
  const result = await run(["a.wav", "missing.wav", "b.wav"]);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toContain("Input File     : 'a.wav'");
  expect(result.stdout).toContain("Input File     : 'b.wav'");
  expect(result.stdout).toContain("Total Duration of 2 files: 00:00:00.15\n");
});
it("expands nested M3U and PLS entries relative to their playlist", async () => {
  expect(await run(["-r", "lists/main.M3U"]))
    .toMatchObject({ exitCode: 0, stdout: "8000\n8000\n16000\n", stderr: "" });
  expect(await run(["-TD", "lists/main.M3U"]))
    .toMatchObject({ exitCode: 0, stdout: "0.250000\n", stderr: "" });
});
// src/formats.c: a failed audio callback stops that playlist, but a successfully
// read playlist returns success. The next top-level operand is still processed.
it("preserves upstream playlist failure status and continues later operands", async () => {
  const result = await run(["-r", "broken.m3u", "missing.m3u", "b.wav"]);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("8000\n16000\n");
  expect(result.stderr).toContain("missing.wav");
  expect(result.stderr).toContain("missing.m3u");
});
it("accepts empty playlists without producing reports", async () => {
  expect(await run(["empty.m3u"]))
    .toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
});
it("bounds recursive playlists and cumulative input and output", async () => {
  const cycle = await run(["cycle.m3u"], { maxFiles: 3 });
  expect(cycle).toMatchObject({ exitCode: 1, stdout: "" });
  expect(cycle.stderr).toContain("Expected bounded input files");
  const output = await run(["-r", "a.wav", "b.wav"], { maxOutputBytes: 5 });
  expect(output).toMatchObject({ exitCode: 1, stdout: "8000\n" });
  expect(output.stderr).toContain("Output byte limit exceeded");
  const input = await run(["-TD", "lists/main.M3U"], { maxInputBytes: 2000 });
  expect(input.exitCode).toBe(1);
  expect(input.stderr).toContain("EFBIG");
});
it("keeps playlist URLs inside the virtual filesystem", async () => {
  const result = await run(["-r", "network.m3u", "b.wav"]);
  expect(result.stdout).toBe("16000\n");
  expect(result.stderr).toContain("ENOENT");
});

it("stops immediately when the shell input budget rejects a read", async () => {
  const reads: number[] = [];
  const result = await run(["-r", "a.wav", "b.wav"], {}, {
    inputBudget: { maxBytes: 1, check(bytes) { reads.push(bytes); throw new Error("Shell input limit"); } }
  });
  expect(result).toMatchObject({ exitCode: 1, stdout: "" });
  expect(result.stderr).toContain("Shell input limit");
  expect(reads).toHaveLength(1);
});
it("preserves cancellation between streamed reports", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel inspection");
  let writes = 0;
  await expect(run(["-V0", "-r", "a.wav", "b.wav"], {}, {
    signal: controller.signal,
    stdout: { async write() { writes++; controller.abort(reason); } }
  })).rejects.toBe(reason);
  expect(writes).toBe(1);
});
