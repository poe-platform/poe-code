import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { audioInfo, audioLimits, createSoxCommand } from "./index.js";
import { playlistFiles } from "./playlist.js";

// Exact virtual files and compact results recorded with SoX 14.4.2, LC_ALL=C.
const reference = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/playlist-bom.json.gz", import.meta.url))).toString()) as {
  info: { name: string; args: string[]; files: Record<string, string>; exitCode: number; stdout: string; missing: boolean }[];
  conversion: { name: string; args: string[]; files: Record<string, string>; exitCode: number; stderr: string; outputHex: string }[];
};

async function fixture(files: Record<string, string>, args: string[]) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const [name, hex] of Object.entries(files)) {
    await writeFuseFile(fs, name.startsWith("/") ? name : "/" + name, Buffer.from(hex, "hex"));
  }
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = {
    args, cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext;
  return { fs, context, stdout, stderr };
}

it.each(reference.info)("preserves literal BOM bytes in the soxi inspection implementation: $name", async (test) => {
  const { context, stdout, stderr } = await fixture(test.files, test.args);
  expect(await audioInfo(context, context.args, audioLimits({}))).toBe(test.exitCode);
  expect(Buffer.concat(stdout).toString()).toBe(test.stdout);
  if (test.missing) {
    expect(Buffer.concat(stderr).toString()).toContain("\ufeffa.wav");
    expect(Buffer.concat(stderr).toString()).toContain("ENOENT");
  } else expect(stderr).toEqual([]);
});

it.each(reference.info.filter(test => test.name.startsWith("bom") && !test.name.startsWith("bom-key")))(
  "preserves BOM filename selection and failure through sox --i: $name", async (test) => {
    const { context, stdout, stderr } = await fixture(test.files, ["--i", ...test.args]);
    expect(await createSoxCommand().execute(context)).toEqual({ exitCode: test.exitCode });
    expect(Buffer.concat(stdout).toString()).toBe(test.stdout);
    if (test.missing) expect(Buffer.concat(stderr).toString()).toContain("\ufeffa.wav");
    else expect(stderr).toEqual([]);
  }
);

it.each(reference.conversion)("preserves literal BOM bytes during conversion: $name", async (test) => {
  const { fs, context, stdout, stderr } = await fixture(test.files, test.args);
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: test.exitCode });
  expect(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex")).toBe(test.outputHex);
  expect(Buffer.concat(stderr).toString()).toBe(test.stderr);
  expect(stdout).toEqual([]);
});

it.each([
  { text: "\ufeffa.wav\né.wav\n", type: "m3u" as const, files: ["/lists/\ufeffa.wav", "/lists/é.wav"] },
  { text: "\ufeffFile1=a.wav\nFile2=é.wav\n", type: "pls" as const, files: ["/lists/é.wav"] },
  { text: " \t\v\fa.wav\t \n# comment\né.wav\n", type: "m3u" as const, files: ["/lists/a.wav", "/lists/é.wav"] }
])("preserves BOM and UTF-8 while trimming ASCII playlist padding: $type $text", ({ text, type, files }) => {
  expect([...playlistFiles(text, "/lists/list." + type, type)]).toEqual(files);
});
