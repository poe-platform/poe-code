import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftoppmCommand, createPdftocairoCommand, runPdftoppmCli, runPdftocairoCli, runPdftoppmCliSync, runPdftocairoCliSync } from "./index.js";

// Explicit wider ranges: pdftoppm renders only the requested first page; Cairo filters first.
// Three ordinary pages: red 80x50, green 60x90, blue 100x40, with corner markers.
const input = new Uint8Array(readFileSync(new URL("./fixtures/singlefile-parity.pdf", import.meta.url)));
const keep = new TextEncoder().encode("KEEP");
const cases = [
  { flags: ["-f", "1", "-l", "3", "-e", "-singlefile"], ppm: [], cairo: [2] },
  { flags: ["-f", "2", "-l", "3", "-o", "-singlefile"], ppm: [], cairo: [3] },
  { flags: ["-f", "2", "-l", "3", "-e", "-singlefile"], ppm: [2], cairo: [2] },
  { flags: ["-f", "1", "-l", "3", "-o", "-singlefile"], ppm: [1], cairo: [1] },
  { flags: ["-f", "2", "-l", "3"], ppm: [2, 3], cairo: [2, 3] },
  { flags: ["-f", "1", "-l", "3", "-o"], ppm: [1, 3], cairo: [1, 3] },
  { flags: ["-f", "1", "-l", "3", "-e"], ppm: [2], cairo: [2] },
  { flags: ["-f", "2", "-e", "-singlefile"], ppm: [2], cairo: [2] },
  { flags: ["-f", "1", "-o", "-singlefile"], ppm: [1], cairo: [1] },
];

for (const retained of [false, true]) for (const cairo of [false, true]) {
  test.each(cases)(`${retained ? "retained" : "buffered"} ${cairo ? "pdftocairo" : "pdftoppm"} selects $flags`, async ({ flags, ppm, cairo: cairoPages }) => {
    const pages = cairo ? cairoPages : ppm;
    const names = pages.map(page => flags.includes("-singlefile") ? "out.png" : `out-${page}.png`);
    const files = new Map<string, Uint8Array>([["in.pdf", input], ["out.png", keep]]);
    const argv = ["-png", "-r", "72", ...flags, "in.pdf", "out"];
    if (retained) {
      const fs = createMemoryFuseFileSystem();
      for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
      const argumentValues = createCommandArguments(argv);
      const result = await (cairo ? createPdftocairoCommand() : createPdftoppmCommand()).execute({
        command: cairo ? "pdftocairo" : "pdftoppm", args: argumentValues.args, argumentValues,
        fs, cwd: "/", env: { TMPDIR: "/scratch" }, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write() { throw new Error("Unexpected stdout"); } },
        stderr: { async write() { throw new Error("Unexpected stderr"); } },
      });
      expect(result.exitCode).toBe(0);
      expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual([...new Set(["in.pdf", "out.png", "scratch", ...names])].sort());
      for (const name of new Set(["out.png", ...names])) files.set(name, await readFuseFile(fs, `/${name}`));
    } else {
      const result = await (cairo ? runPdftocairoCli : runPdftoppmCli)(argv, files);
      expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
      expect([...files.keys()].sort()).toEqual([...new Set(["in.pdf", "out.png", ...names])].sort());
      expect(files.get("in.pdf")).toEqual(input);
    }
    if (!names.includes("out.png")) expect(new TextDecoder().decode(files.get("out.png"))).toBe("KEEP");
    for (let i = 0; i < pages.length; i++) {
      const image = decodePng(files.get(names[i]!)!);
      const [width, height] = [[80, 50], [60, 90], [100, 40]][pages[i]! - 1]!;
      expect([image.width, image.height]).toEqual([width, height]);
      const center = (Math.floor(image.height / 2) * image.width + Math.floor(image.width / 2)) * 4;
      expect([...image.data.subarray(center, center + 4)]).toEqual([[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]][pages[i]! - 1]);
    }
  });
}

test("synchronous singlefile filtering preserves empty stdout and forced page numbering", () => {
  const files = new Map<string, Uint8Array>([["in.pdf", input], ["out_7.png", keep]]);
  const flags = ["-png", "-r", "72", "-f", "2", "-l", "3", "-singlefile", "-forcenum", "-setpageno", "7", "-sep", "_"];
  expect(runPdftoppmCliSync([...flags, "-o", "in.pdf", "out"], files)).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(files.get("out_7.png")).toEqual(keep);
  const stdout = runPdftoppmCliSync([...flags, "-o", "in.pdf", "-"], files);
  expect(stdout).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(stdout.stdoutBytes?.length ?? 0).toBe(0);
  expect(runPdftoppmCliSync([...flags, "-e", "in.pdf", "out"], files).exitCode).toBe(0);
  expect(decodePng(files.get("out_7.png")!)).toMatchObject({ width: 60, height: 90 });
  expect([...files.keys()].sort()).toEqual(["in.pdf", "out_7.png"]);
});

// Poppler 24.08 source normalizes the implicit last page before checking parity.
// This also rejects explicit one-page ranges, but not wider singlefile ranges.
for (const cairo of [false, true]) for (const route of ["retained", "buffered", "sync"] as const) {
  test.each([
    ["-singlefile", "-e", "-f", "1"],
    ["-singlefile", "-o", "-f", "2"],
    ["-singlefile", "-e", "-f", "1", "-l", "0"],
    ["-singlefile", "-o", "-f", "2", "-l", "-1"],
    ["-singlefile", "-o", "-f", "2", "-l", "2"],
    ["-e", "-f", "3"],
  ].map(flags => ({ flags })))(`${route} ${cairo ? "pdftocairo" : "pdftoppm"} rejects an excluded single-page range $flags`, async ({ flags }) => {
    for (const output of ["out", "-"]) {
      const files = new Map<string, Uint8Array>([["in.pdf", input], ["out.png", keep]]);
      const argv = ["-png", "-r", "72", ...flags, "in.pdf", output];
      const diagnostic = "Invalid even/odd page selection, no pages match criteria.\n";
      if (route === "retained") {
        const fs = createMemoryFuseFileSystem();
        for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
        const argumentValues = createCommandArguments(argv);
        let stderr = "", live = 0;
        const result = await (cairo ? createPdftocairoCommand() : createPdftoppmCommand()).execute({
          command: cairo ? "pdftocairo" : "pdftoppm", args: argumentValues.args, argumentValues,
          fs, cwd: "/", env: { TMPDIR: "/scratch" }, signal: new AbortController().signal,
          memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
          stdin: (async function* () {})(),
          stdout: { async write() { throw new Error("Unexpected stdout"); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        expect(result.exitCode).toBe(99);
        expect(stderr).toBe(diagnostic);
        expect(live).toBe(0);
        expect(await readFuseFile(fs, "/out.png")).toEqual(keep);
        expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
        expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["in.pdf", "out.png", "scratch"]);
      } else {
        const run = cairo
          ? (route === "sync" ? runPdftocairoCliSync : runPdftocairoCli)
          : (route === "sync" ? runPdftoppmCliSync : runPdftoppmCli);
        const result = await run(argv, files);
        expect(result).toMatchObject({ exitCode: 99, stdout: "", stderr: diagnostic });
        expect(result.stdoutBytes?.length ?? 0).toBe(0);
        expect([...files]).toEqual([["in.pdf", input], ["out.png", keep]]);
      }
    }
  });
}

for (const route of ["retained", "buffered", "sync"] as const) {
  test(`${route} Cairo SVG keeps its implicit full range before parity filtering`, async () => {
    const files = new Map<string, Uint8Array>([["in.pdf", input]]);
    const argv = ["-svg", "-e", "-f", "1", "in.pdf", "out.svg"];
    let svg: Uint8Array;
    if (route === "retained") {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/in.pdf", input);
      const argumentValues = createCommandArguments(argv);
      const result = await createPdftocairoCommand().execute({
        command: "pdftocairo", args: argumentValues.args, argumentValues,
        fs, cwd: "/", env: { TMPDIR: "/scratch" }, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write() { throw new Error("Unexpected stdout"); } },
        stderr: { async write() { throw new Error("Unexpected stderr"); } },
      });
      expect(result.exitCode).toBe(0);
      svg = await readFuseFile(fs, "/out.svg");
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } else {
      const result = await (route === "sync" ? runPdftocairoCliSync : runPdftocairoCli)(argv, files);
      expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
      svg = files.get("out.svg")!;
    }
    expect(new TextDecoder().decode(svg)).toContain('width="40pt" height="80pt"');
  });
}
