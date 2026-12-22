import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { expect, it, onTestFinished } from "vitest";
import { createSoxCommand, type SoxLimits } from "./index.js";
import reference from "./annotations-report-reference.json" with { type: "json" };

async function run(fixture: typeof reference.cases[number], flags: string[] = [], limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const bytes = Buffer.from(fixture.hex, "hex");
  await writeFuseFile(fs, "/" + fixture.path, bytes);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["--i", ...flags, fixture.path], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async (data: Uint8Array) => { stdout.push(data.slice()); } },
    stderr: { write: async (data: Uint8Array) => { stderr.push(data.slice()); } }
  } as unknown as CommandContext);
  expect(await readFuseFile(fs, "/" + fixture.path)).toEqual(new Uint8Array(bytes));
  return { exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

it.each(reference.cases)("preserves annotation records in the recorded $name report", async fixture => {
  const report = await run(fixture);
  expect(report.exitCode).toBe(0);
  expect(report.stderr).toBe("");
  expect(report.stdout.slice(report.stdout.indexOf("Comment"))).toBe(fixture.stdout.slice(fixture.stdout.indexOf("Comment")));
  expect(await run(fixture, ["-a"])).toEqual({ exitCode: 0, stdout: fixture.annotations, stderr: "" });
});

it("counts preserved UTF-8 records in the default report output budget", async () => {
  const fixture = reference.cases[0]!, maxOutputBytes = Buffer.byteLength(fixture.stdout);
  expect(await run(fixture, [], { maxOutputBytes })).toEqual({ exitCode: 0, stdout: fixture.stdout, stderr: "" });
  expect(await run(fixture, [], { maxOutputBytes: maxOutputBytes - 1 })).toEqual({
    exitCode: 1, stdout: "", stderr: "sox: Output byte limit exceeded\n"
  });
});
