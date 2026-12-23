import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";
import { probe } from "./probe.js";
import { formatProbeText } from "./probe-text.js";

// Recorded FFprobe 7.0.2 output, including the original PCM16 FLAC inputs.
const cases: { name: string; args: string[]; inputHex: string; native: string; value: string }[] =
  JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/flat-shell-escaping.json.gz", import.meta.url))).toString());

it.each(cases)("matches native flat escaping for FLAC case $name", async fixture => {
  const bytes = Buffer.from(fixture.inputHex, "hex");
  expect(probe(bytes, fixture.args)).toBe(fixture.native);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.flac", bytes);
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand({ limits: { maxOutputBytes: Buffer.byteLength(fixture.native) } }).execute({
    command: "ffprobe", ...createCommandArguments(fixture.args), cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode).toBe(0);
  expect(stderr).toBe("");
  expect(stdout).toBe(fixture.native);
});

it("escapes retained text incrementally, preserving tabs and memory accounting", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 128 });
  let read = 0, output = "";
  const parts = ['a', '\\', '$', '`', '"', '\t', '\n', '\r'];
  const formatted = formatProbeText({ mode: "flat", text: { kind: "text", chunks: function* () {
    for (const part of parts) { read++; yield part; }
  } } }, undefined, budget);
  expect(await formatted.next()).toEqual({ value: '"', done: false });
  expect(read).toBe(0);
  output += '"';
  for await (const part of formatted) output += part;
  expect(output).toBe('"a\\\\\\$\\`\\"\t\\n\\r"');
  expect(budget.getStats().currentMemoryBytes).toBe(0);
});
