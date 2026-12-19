import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import type { MediaResourceLimits } from "@poe-code/mp4-ast";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixtures from "../../mp4-ast/src/fixtures/mkv-png-covers.json" with { type: "json" };

async function probe(fixture: typeof fixtures[number], args: string[], limits: MediaResourceLimits = {}, signal = new AbortController().signal) {
  const bytes = Buffer.from(fixture.inputHex, "hex");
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

// Compact recorded FFprobe results for a PNG alone and after two text attachments.
for (const fixture of fixtures) {
  for (const entry of fixture.cases) it(`selects Matroska cover streams: ${entry.name}`, async () => {
    const result = await probe(fixture, entry.args);
    expect(result.exitCode, result.diagnostic).toBe(0);
    expect(JSON.parse(result.output)).toEqual(entry.expected);
  });

  it(`excludes ${fixture.name} attached pictures with V`, async () => {
    const args = ["-select_streams", "V", "-show_streams", "-of", "json", "/in.mkv"];
    const result = await probe(fixture, args);
    expect(result.exitCode, result.diagnostic).toBe(0);
    expect(JSON.parse(result.output).streams).toEqual([]);
  });
}

const fixture = fixtures[1]!;
const entry = fixture.cases.find(entry => entry.name === "mixed/v/identity")!;
it("classifies a PNG cover from stdin and synchronous probing", async () => {
  const args = [...entry.args.slice(0, -1), "-"];
  const result = await probe(fixture, args);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output)).toEqual(entry.expected);
  expect(evalSyncFfprobe(Buffer.from(fixture.inputHex, "hex"), args)).toBe(result.output);
});

for (const [limit, value] of Object.entries({ maxInputBytes: fixture.inputHex.length / 2 - 1, maxOutputBytes: 32, maxMemoryBytes: 1, maxStreams: 5 })) {
  it(`enforces ${limit} with an attached PNG`, async () => {
    const result = await probe(fixture, entry.args, { [limit]: value });
    expect(result.exitCode).not.toBe(0);
    expect(result.diagnostic).toContain(limit);
  });
}

it("preserves cancellation while probing an attached PNG", async () => {
  await expect(probe(fixture, entry.args, {}, AbortSignal.abort(new Error("cover cancelled")))).rejects.toThrow("cover cancelled");
});
