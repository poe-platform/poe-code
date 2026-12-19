import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import cases from "./fixtures/png-ztxt.json" with { type: "json" };

// Recorded FFprobe WASM 5.1.4 results: zlib-compressed Title=Chart and controls.
it.each(cases)("reports PNG text: $name", async ({ args, inputHex, expected }) => {
  const bytes = Buffer.from(inputHex, "hex");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.png", bytes);
  let output = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(args),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { throw new Error(new TextDecoder().decode(chunk)); } }
  });
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(output)).toEqual(expected);
});

it("keeps compressed PNG tags in the synchronous probe", () => {
  const entry = cases[2]!;
  const bytes = Buffer.from(entry.inputHex, "hex");
  expect(JSON.parse(evalSyncFfprobe(bytes, entry.args, () => bytes)!)).toEqual(entry.expected);
});
