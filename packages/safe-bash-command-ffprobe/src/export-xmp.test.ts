import { readFileSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixture from "./fixtures/export-xmp.json" with { type: "json" };

const bytes = readFileSync(new URL("./fixtures/export-xmp.mp4", import.meta.url));

const enabled = fixture.cases[2]!;
const disabled = fixture.cases[0]!;
const cases = [...fixture.cases,
  { name: "disabled by default", args: disabled.args.filter((_, index) => index !== 2 && index !== 3), expected: disabled.expected },
  { name: "stdin", args: [...enabled.args.slice(0, -1), "-"], expected: enabled.expected },
  { name: "last option wins", args: ["-export_xmp", "1", ...disabled.args], expected: disabled.expected }
];

for (const { name, args, expected } of cases) {
  it(`matches recorded MOV metadata: ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.mp4", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: fixture.limits }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {
        if (args.at(-1) !== "-") throw new Error("must read the mounted file");
        yield bytes;
      } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(JSON.parse(stdout)).toEqual(expected);
  });
}

it("exports MOV XMP through synchronous probing", () => {
  const { args, expected } = fixture.cases[2]!;
  expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
});

for (const args of [["-export_xmp"], ["-export_xmp", "invalid", "/in.mp4"]]) {
  it(`rejects invalid XMP options before reading input: ${args.join(" ")}`, async () => {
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
    expect(stderr).toContain(args.length === 1 ? "Missing value for -export_xmp" : "-export_xmp requires");
  });
}
