import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { createSoxCommand } from "./index.js";
import { readFormat } from "./formats.js";
import reference from "./vorbis-length-reference.json" with { type: "json" };

it.each([
  { type: "ogg", limits: {} },
  { type: "vorbis", limits: {} },
  { type: "ogg", limits: { maxSamples: reference.frames, maxOutputBytes: reference.frames * 2 } }
])("decodes $type only through the final Ogg granule with $limits", async ({ type, limits }) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/input.ogg", Buffer.from(reference.inputHex, "hex"));
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    command: "sox",
    args: ["-D", "-t", type, "/input.ogg", "-t", "raw", "-e", "signed-integer", "-b", "16", "-L", "/out.raw"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  });
  expect(result.exitCode, Buffer.concat(stderr).toString()).toBe(0);
  expect(Buffer.concat(stderr).toString()).toBe("");
  const output = Buffer.from(await readFuseFile(fs, "/out.raw"));
  expect(output.length).toBe(reference.frames * 2);
  const expected = Buffer.from(reference.pcm16Hex, "hex");
  for (let offset = 0; offset < expected.length; offset += 2)
    expect(Math.abs(output.readInt16LE(offset) - expected.readInt16LE(offset))).toBeLessThanOrEqual(1);
});

it("rejects Vorbis presentation frames beyond the sample limit", () => {
  expect(() => readFormat(Buffer.from(reference.inputHex, "hex"), { type: "ogg" }, reference.frames - 1, () => {}))
    .toThrow("Audio sample limit exceeded");
});
