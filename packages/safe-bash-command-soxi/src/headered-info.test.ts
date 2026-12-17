import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { it, expect, onTestFinished } from "vitest";
import { createSoxiCommand } from "./index.js";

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
