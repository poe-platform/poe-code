import { readFileSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import cases from "./fixtures/use-tfdt.json" with { type: "json" };

for (const { name, file, args, expected, limits } of cases) {
  it(`selects recorded fragment clocks: ${name}`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/${file}`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.mp4", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { [Symbol.asyncIterator]() { throw new Error("must read the mounted file"); } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(JSON.parse(stdout)).toEqual(expected);
  });
}

for (const value of ["0", "false", "no", "off", "1", "true", "yes", "on"]) {
  it(`accepts -use_tfdt ${value} during synchronous probing`, () => {
    const row = cases.find(row => row.name === `dual-clock/2048/auto/${["0", "false", "no", "off"].includes(value) ? "0" : "1"}`)!;
    const bytes = readFileSync(new URL(`./fixtures/${row.file}`, import.meta.url));
    const args = [...row.args]; args[args.indexOf("-use_tfdt") + 1] = value;
    args.splice(args.indexOf("-read_intervals"), 2);
    const result = JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!);
    expect(result.packets.slice(0, 2)).toEqual(row.expected.packets);
  });
}

for (const args of [["-use_tfdt"], ["-use_tfdt", "invalid", "/in.mp4"], ["-use_tfdt", "2", "/in.mp4"]]) {
  it(`rejects invalid clock options before reading input: ${args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { [Symbol.asyncIterator]() { throw new Error("must not read input"); } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toContain(args.length === 1 ? "Missing value for -use_tfdt" : "-use_tfdt requires");
  });
}
