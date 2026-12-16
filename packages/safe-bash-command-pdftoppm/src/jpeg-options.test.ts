import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { drainCooperativeSteps } from "safe-bash-contracts/yield";
import { expect, it } from "vitest";
import { parsePdftoppmArgsSteps } from "./parse.js";
import { createPdftoppmCommand, createPdftocairoCommand, runPdftoppmCli, runPdftoppmCliSync, runPdftocairoCli, runPdftocairoCliSync } from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/jpeg-progressive.pdf", import.meta.url)));
const existing = new TextEncoder().encode("KEEP");
const args = ["-jpeg", "-singlefile", "-r", "8", "in.pdf", "out"];
// Recorded with Poppler 24.02.0: pdftoppm prints these and renders (status 0),
// while pdftocairo returns 99 and leaves the output untouched, including with -q.
const invalid = [
  ["bogus=1", 'Unknown jpeg option "bogus"\n'],
  ["quality", 'Unknown jpeg option "quality"\n'],
  ["Quality=75", 'Unknown jpeg option "Quality"\n'],
  [",quality=75", 'Unknown jpeg option ""\n'],
  ["quality=75,,optimize=y", 'Unknown jpeg option ""\n'],
  ["quality=bad", "Invalid jpeg quality\n"],
  ["quality=1.5", "Invalid jpeg quality\n"],
  ["quality=0x50", "Invalid jpeg quality\n"],
  ["quality= 75", "Invalid jpeg quality\n"],
  ["quality=75 ", "Invalid jpeg quality\n"],
  ["quality=-1", "jpeg quality must be between 0 and 100\n"],
  ["quality=101", "jpeg quality must be between 0 and 100\n"],
  ["progressive=yes", 'jpeg progressive option must be "y" or "n"\n'],
  ["optimize=Y", 'jpeg optimize option must be "y" or "n"\n'],
] as const;

it.each(invalid)("diagnoses JPEG option %s", async (options, jpegDiagnostics) => {
  expect(await drainCooperativeSteps(parsePdftoppmArgsSteps(["-jpegopt", options, ...args], false)))
    .toMatchObject({ jpegDiagnostics });
});

it.each([
  ["", 75, false, false],
  ["quality=0", 0, false, false],
  ["quality=100", 100, false, false],
  ["quality=", 0, false, false],
  ["quality=+75", 75, false, false],
  ["quality=75,", 75, false, false],
  ["quality=20,quality=90,progressive=y,optimize=y", 90, true, true],
  ["optimise=y,progressive=y,progressive=n", 75, false, true],
] as const)("accepts JPEG option %s", async (options, jpegQuality, jpegProgressive, jpegOptimize) => {
  expect(await drainCooperativeSteps(parsePdftoppmArgsSteps(["-jpegopt", options, ...args], false)))
    .toMatchObject({ jpegDiagnostics: "", jpegQuality, jpegProgressive, jpegOptimize });
});

it("stops at the first invalid option and uses the last -jpegopt argument", async () => {
  expect(await drainCooperativeSteps(parsePdftoppmArgsSteps(["-jpegopt", "quality=20,bogus=1,progressive=y", ...args], false)))
    .toMatchObject({ jpegQuality: 20, jpegProgressive: false, jpegDiagnostics: invalid[0][1] });
  expect(await drainCooperativeSteps(parsePdftoppmArgsSteps(["-jpegopt", "bogus=1", "-jpegopt", "quality=90", ...args], false)))
    .toMatchObject({ jpegQuality: 90, jpegDiagnostics: "" });
});

it.each([
  [runPdftoppmCli, false], [runPdftoppmCliSync, false],
  [runPdftocairoCli, true], [runPdftocairoCliSync, true],
] as const)("preserves the buffered command's JPEG error policy", async (run, cairo) => {
  const files = new Map([["in.pdf", input], ["out.jpg", existing]]);
  const result = await run(["-q", "-jpegopt", "bogus=1", ...args], files);
  expect(result).toEqual({ exitCode: cairo ? 99 : 0, stdout: "", stderr: invalid[0][1] });
  expect(files.size).toBe(2);
  expect(files.get("in.pdf")).toBe(input);
  if (cairo) expect(files.get("out.jpg")).toBe(existing);
  else expect(files.get("out.jpg")!.slice(0, 2)).toEqual(Uint8Array.of(255, 216));
  expect(await run(["-jpegopt", "quality=90,progressive=y,optimize=y", ...args], files))
    .toEqual({ exitCode: 0, stdout: "", stderr: "" });
  expect(files.get("out.jpg")!.slice(0, 2)).toEqual(Uint8Array.of(255, 216));
});

it.each([createPdftoppmCommand, createPdftocairoCommand])("preserves retained command output and input behavior", async create => {
  const command = create(), cairo = command.name === "pdftocairo";
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/out.jpg", existing);
  let stdout = "", stderr = "", reads = 0;
  const argumentValues = createCommandArguments(["-q", "-jpegopt", "bogus=1", "-jpeg", "-singlefile", "-r", "8", "-", "out"]);
  try {
    const result = await command.execute({
      command: command.name, args: argumentValues.args, argumentValues, fs, cwd: "/", env: { TMPDIR: "/scratch" },
      signal: new AbortController().signal, stdin: (async function* () { reads++; yield input; })(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    expect(result.exitCode).toBe(cairo ? 99 : 0);
    expect(stdout).toBe("");
    expect(stderr).toBe(invalid[0][1]);
    expect(reads).toBe(cairo ? 0 : 1);
    const output = await readFuseFile(fs, "/out.jpg");
    if (cairo) {
      expect(output).toEqual(existing);
      expect(await readFuseDirectory(fs, "/")).toHaveLength(1);
    } else {
      expect(output.slice(0, 2)).toEqual(Uint8Array.of(255, 216));
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    }
  } finally { await fs.destroy(); }
});

it.each([runPdftocairoCli, runPdftocairoCliSync])("rejects JPEG options for Cairo non-JPEG outputs before reading input", async run => {
  expect(await run(["-pdf", "-jpegopt", "quality=90", "missing.pdf", "out.pdf"], new Map()))
    .toEqual({ exitCode: 99, stdout: "", stderr: "Error: -jpegopt may only be used with jpeg output.\n" });
});
