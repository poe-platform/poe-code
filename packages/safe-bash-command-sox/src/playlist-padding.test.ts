import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { playlistFiles } from "./playlist.js";

// Recorded SoX 14.4.2 results under LC_ALL=C, with the original virtual file bytes.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/playlist-padding.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; files: Record<string, string>;
  exitCode: number; stdout: string; stderr: string; outputHex?: string;
}[];

it.each(cases)("preserves C-locale playlist filename boundaries: $name", async (test) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const [path, hex] of Object.entries(test.files))
    await writeFuseFile(fs, path.startsWith("/") ? path : `/${path}`, Buffer.from(hex, "hex"));
  let stdout = "", stderr = "";
  const context = {
    args: test.outputHex === undefined ? ["--i", ...test.args] : test.args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout += new TextDecoder().decode(bytes); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr += new TextDecoder().decode(bytes); } }
  } as unknown as CommandContext;
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: test.exitCode });
  expect({ stdout, stderr }).toEqual({ stdout: test.stdout, stderr: test.stderr });
  if (test.outputHex !== undefined)
    expect(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex")).toBe(test.outputHex);
});

it("skips leading ASCII whitespace but retains trailing vertical tabs and interior BOMs", () => {
  expect([...playlistFiles(" \t\v\fa.wav \t\f\n\v\t\n\ufeffa.wav\na.wav\v\n", "lists/list.m3u", "m3u")])
    .toEqual(["lists/a.wav", "lists/\ufeffa.wav", "lists/a.wav\v"]);
  expect([...playlistFiles("[playlist]\n\ufeffFile1=ignored.wav\n \t\v\fFile2= a.wav\v\n", "lists/list.pls", "pls")])
    .toEqual(["lists/ a.wav\v"]);
});
