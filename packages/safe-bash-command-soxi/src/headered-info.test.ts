import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { it, expect, onTestFinished } from "vitest";
import { createSoxiCommand } from "./index.js";

it("reads the streaming AIFF header count through the published SoX dependency", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  // SoX 14.4.2 stdout: eight mono PCM16 frames, with non-seekable sizes.
  const bytes = Buffer.from("464f524d7f00005041494646434f4d540000001a0001e74ac2100000001050726f63657373656420627920536f58434f4d4d0000001200013f8000000010400bfa0000000000000053534e447f00000800000000000000001234dcbb0456f8983456ba990678f766", "hex");
  await writeFuseFile(fs, "/in.aiff", bytes);
  let stdout = "", stderr = "";
  const context = {
    args: ["-s", "in.aiff"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async (data: Uint8Array) => { stdout += new TextDecoder().decode(data); } },
    stderr: { write: async (data: Uint8Array) => { stderr += new TextDecoder().decode(data); } }
  } as unknown as CommandContext;
  expect(await createSoxiCommand({ limits: { maxInputBytes: bytes.length, maxSamples: 1 } }).execute(context)).toEqual({ exitCode: 0 });
  expect(stdout).toBe("1065353216\n");
  expect(stderr).toBe("");
  expect(await readFuseFile(fs, "/in.aiff")).toEqual(new Uint8Array(bytes));
  stdout = "";
  expect(await createSoxiCommand({ limits: { maxInputBytes: bytes.length - 1 } }).execute(context)).toEqual({ exitCode: 1 });
  expect(stdout).toBe("");
  expect(stderr).toContain("EFBIG");
});

it("inspects compressed WAV and VOC through the published SoX dependency", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const wav = Uint8Array.from(Buffer.from("UklGRjgAAABXQVZFZm10IBQAAAARAAEAQB8AAHgbAAAIAAQAAgAJAGRhdGEQAAAAAAAAAAAAAAAAAAAAAAAAAA==", "base64"));
  const voc = new Uint8Array([...new TextEncoder().encode("Creative Voice File\x1a"), 26, 0, 20, 1, 31, 17, 1, 4, 0, 0, 131, 0, 128, 128, 0]);
  await writeFuseFile(fs, "/a.wav", wav);
  await writeFuseFile(fs, "/a.voc", voc);
  let stdout = "", stderr = "";
  const context = {
    args: ["-e", "a.wav", "a.voc"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout += new TextDecoder().decode(bytes); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr += new TextDecoder().decode(bytes); } }
  } as unknown as CommandContext;
  expect(await createSoxiCommand().execute(context)).toEqual({ exitCode: 0 });
  expect(stdout).toBe("IMA ADPCM\nUnsigned Integer PCM\n");
  expect(stderr).toBe("");
  expect(await readFuseFile(fs, "/a.wav")).toEqual(wav);
  expect(await readFuseFile(fs, "/a.voc")).toEqual(voc);
  stdout = "";
  await writeFuseFile(fs, "/a.voc", voc.subarray(0, voc.length - 2));
  expect(await createSoxiCommand().execute({ ...context, args: ["a.voc"] })).toEqual({ exitCode: 1 });
  expect(stdout).toBe("");
  expect(stderr).toContain("Truncated");
});
