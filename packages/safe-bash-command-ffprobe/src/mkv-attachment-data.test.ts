import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import type { MediaResourceLimits } from "@poe-code/mp4-ast";
import { createFfprobeCommand } from "./media.js";
import fixture from "./fixtures/mkv-attachment-data.json" with { type: "json" };

const bytes = Buffer.from(fixture.inputHex, "hex");
async function probe(args: string[], limits: MediaResourceLimits = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.mkv", bytes);
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand({ limits: { ...fixture.limits, ...limits } }).execute({
    command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs, signal,
    stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  return { ...result, output, diagnostic };
}

// Recorded FFprobe results for two independent text attachment payloads.
for (const entry of fixture.cases) it(`reports Matroska attachment data for ${entry.name}`, async () => {
  const result = await probe(entry.args);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output)).toEqual(entry.expected);
});

it("reports attachment sizes without exposing unrequested bytes", async () => {
  const result = await probe(["-select_streams", "t", "-show_entries", "stream=index,extradata_size,extradata,extradata_hash", "-of", "json", "/in.mkv"]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output).streams).toEqual([{ index: 3, extradata_size: 13 }, { index: 4, extradata_size: 19 }]);
});

it("reports selected attachment bytes from stdin", async () => {
  const entry = fixture.cases[2]!;
  const result = await probe([...entry.args.slice(0, -1), "-"]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output)).toEqual(entry.expected);
});

for (const [limit, value] of Object.entries({ maxInputBytes: bytes.length - 1, maxOutputBytes: 32, maxMemoryBytes: 1 })) {
  it(`enforces ${limit} for attachment data`, async () => {
    const result = await probe(fixture.cases[0]!.args, { [limit]: value });
    expect(result.exitCode).not.toBe(0);
    expect(result.diagnostic).toContain(limit);
  });
}

it("preserves cancellation for attachment data", async () => {
  await expect(probe(fixture.cases[0]!.args, {}, AbortSignal.abort(new Error("attachment cancelled")))).rejects.toThrow("attachment cancelled");
});
