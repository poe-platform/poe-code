import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixture from "./fixtures/wav-ignore-length.json" with { type: "json" };

const bytes = Buffer.from(fixture.inputHex, "hex");

it.each([
  ...fixture.cases,
  { value: "1", output: fixture.cases[0]!.output },
  { value: "0", output: fixture.cases[1]!.output }
])("matches recorded WAV packets for -ignore_length $value", async ({ value, output }) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", bytes);
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand({ limits: fixture.limits }).execute({
    command: "ffprobe", ...createCommandArguments(["-v", "error", "-f", "wav", "-ignore_length", value,
      "-show_entries", "packet=pts,duration,pos,size", "-of", "json", "/in.wav"]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  expect(JSON.parse(stdout)).toEqual(output);
});

it.each(["2", "-1", "bad", "", " true", "false "])("rejects invalid -ignore_length %j", async value => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(["-ignore_length", value, "/in.wav"]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode).toBe(1);
  expect(stdout).toBe("");
  expect(stderr).toContain("-ignore_length requires");
});

it("shares boolean parsing with synchronous probing", () => {
  const args = ["-f", "wav", "-ignore_length", "yes", "-show_entries", "packet=pts,duration,pos,size", "-of", "json", "/in.wav"];
  expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(fixture.cases[0]!.output);
  args[3] = "bad";
  expect(evalSyncFfprobe(undefined, args, () => bytes)).toBeUndefined();
});
