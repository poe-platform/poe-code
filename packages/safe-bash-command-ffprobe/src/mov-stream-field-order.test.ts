import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/mov-stream-field-order.json.gz", import.meta.url))).toString()) as {
  inputHex: string;
  cases: { name: string; args: string[]; stdout: string }[];
};
const bytes = Buffer.from(fixture.inputHex, "hex");

it.each(fixture.cases)("prints MOV stream fields in native schema order: $name", async ({ args, stdout }) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.mov", bytes);
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(diagnostic).toBe("");
  expect(result.exitCode).toBe(0);
  expect(output).toBe(stdout);
  expect(evalSyncFfprobe(bytes, args, () => bytes)).toBe(stdout);
});
