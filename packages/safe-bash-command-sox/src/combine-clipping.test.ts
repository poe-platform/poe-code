import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import reference from "./combine-clipping-reference.json" with { type: "json" };

it.each(reference.cases)("matches recorded combining warnings and PCM: $name", async fixture => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const [name, hex] of Object.entries(reference.files))
    await writeFuseFile(fs, name, Buffer.from(hex, "hex"));
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand().execute({
    command: "sox", args: fixture.args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async () => {} },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext);
  expect(result.exitCode, Buffer.concat(stderr).toString()).toBe(fixture.exitCode);
  expect(Buffer.from(await readFuseFile(fs, "/out371.raw")).toString("hex")).toBe(fixture.hex);
  expect(Buffer.concat(stderr).toString()).toBe(fixture.stderr);
});
