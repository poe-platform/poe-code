import { createHash } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createSoxCommand } from "./index.js";
import reference from "./tremolo-precision-reference.json" with { type: "json" };

// Recorded native PCM16 narrowing and PCM32 controls, including sample 136
// (798 at PCM16, 52330957 at PCM32). No native process runs in this suite.
it.each(reference.cases)("matches native output precision: $name", async test => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = Buffer.from(reference.inputs[test.channels === 1 ? "1" : "2"], "hex");
  await writeFuseFile(fs, "/in.wav", input);
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand().execute({
    command: "sox", args: test.args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async () => {} },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } }
  });
  expect(result.exitCode, Buffer.concat(stderr).toString()).toBe(0);
  expect(stderr).toEqual([]);
  const output = await readFuseFile(fs, "/out.raw");
  expect(output).toHaveLength(256 * test.channels * test.bits / 8);
  expect(createHash("sha256").update(output).digest("hex")).toBe(test.sha256);
  expect(Buffer.from(await readFuseFile(fs, "/in.wav"))).toEqual(input);
});
