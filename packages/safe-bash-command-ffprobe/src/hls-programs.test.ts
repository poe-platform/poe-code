import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/hls-programs.json", import.meta.url), "utf8")) as {
  files: Record<string, string>;
  cases: { name: string; args: string[]; expected: unknown }[];
};

it.each(fixture.cases)("matches recorded FFprobe HLS output for $name", async ({ args, expected }) => {
  const fs = createMemoryFuseFileSystem();
  for (const [name, hex] of Object.entries(fixture.files)) {
    await writeFuseFile(fs, `/${name}`, Buffer.from(hex, "hex"));
  }
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, diagnostic).toBe(0);
  expect(diagnostic).toBe("");
  expect(JSON.parse(output)).toEqual(expected);
});
