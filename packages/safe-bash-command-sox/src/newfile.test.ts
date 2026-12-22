import { expect, it, onTestFinished } from "vitest";
import {
  createMemoryFuseFileSystem,
  readFuseFile,
  resolveFusePath,
  writeFuseFile
} from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { outputFilename } from "./combine.js";
import { createSoxCommand } from "./index.js";
import reference from "./newfile-reference.json" with { type: "json" };

it.each(reference.cases)("matches recorded SoX newfile names and PCM: $args", async (fixture) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = Buffer.from(fixture.inputHex, "hex");
  await writeFuseFile(fs, "/input.wav", input);
  const stdout: Uint8Array[] = [],
    stderr: Uint8Array[] = [];
  const result = await createSoxCommand().execute({
    args: fixture.args,
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: {
      write: async (bytes: Uint8Array) => {
        stdout.push(bytes.slice());
      }
    },
    stderr: {
      write: async (bytes: Uint8Array) => {
        stderr.push(bytes.slice());
      }
    }
  } as unknown as CommandContext);
  expect(result.exitCode).toBe(fixture.exitCode);
  expect(Buffer.concat(stdout)).toHaveLength(0);
  expect(Buffer.concat(stderr).toString()).toBe(fixture.stderr);
  expect(Buffer.from(await readFuseFile(fs, "/input.wav")).toString("hex")).toBe(fixture.inputHex);
  const directory = await resolveFusePath(fs, "/");
  const handle = await fs.opendir(directory.ino);
  const page = await fs.readdir(directory.ino, handle, 0n, 100);
  await fs.releasedir(directory.ino, handle);
  const names = page.entries
    .map((entry) => new TextDecoder().decode(entry.name))
    .filter((name) => name.endsWith(".raw"));
  expect(names.sort()).toEqual(Object.keys(fixture.outputs).sort());
  for (const [name, hex] of Object.entries(fixture.outputs)) {
    expect(Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex")).toBe(hex);
  }
});

it.each([
  [1, "01", "001", "0001"],
  [2, "02", "002", "0002"],
  [3, "03", "003", "0003"],
  [4, "04", "004", "0004"],
  [5, "05", "005", "0005"],
  [6, "06", "006", "0006"],
  [7, "07", "007", "0007"],
  [8, "08", "008", "0008"],
  [9, "09", "009", "0009"],
  [10, "10", "010", "0010"],
  [11, "11", "011", "0011"]
] as const)("preserves every numbering width at file %i", (number, two, three, four) => {
  expect(outputFilename("clip%n.raw", number)).toBe(`clip${two}.raw`);
  expect(outputFilename("a%n-b%2n-c%n.raw", number)).toBe(`a${two}-b${two}-c${two}.raw`);
  expect(outputFilename("clip%1n.raw", number)).toBe(`clip${number}.raw`);
  expect(outputFilename("clip%2n.raw", number)).toBe(`clip${two}.raw`);
  expect(outputFilename("clip%4n.raw", number)).toBe(`clip${four}.raw`);
  expect(outputFilename("clip.raw", number)).toBe(`clip${three}.raw`);
});
