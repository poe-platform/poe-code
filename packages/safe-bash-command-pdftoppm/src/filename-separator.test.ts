import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftoppmCommand, runPdftoppmCli } from "./index.js";

const pages = new Uint8Array(readFileSync(new URL("./fixtures/separator-pages.pdf", import.meta.url)));
const one = new Uint8Array(readFileSync(new URL("./fixtures/separator-one.pdf", import.meta.url)));
const keep = new TextEncoder().encode("KEEP");
const range = ["-f", "9", "-l", "10"];

// Poppler 24.02: only the first ASCII separator character enters the filename.
test.each([
  { input: pages, flags: [...range, "-sep", "__"], names: ["out_09.png", "out_10.png"] },
  { input: pages, flags: [...range, "-sep", "+suffix"], names: ["out+09.png", "out+10.png"] },
  { input: pages, flags: [...range, "-sep", "_"], names: ["out_09.png", "out_10.png"] },
  { input: pages, flags: [...range, "-sep", ""], names: ["out09.png", "out10.png"] },
  { input: pages, flags: range, names: ["out-09.png", "out-10.png"] },
  { input: pages, flags: [...range, "-sep", "__", "-e"], names: ["out_10.png"] },
  { input: pages, flags: [...range, "-sep", "__", "-singlefile"], names: ["out.png"] },
  { input: pages, flags: [...range, "-sep", "__", "-singlefile", "-forcenum"], names: ["out_09.png"] },
  { input: pages, flags: [...range, "-sep", "__", "-singlefile", "-forcenum", "-setpageno", "7"], names: ["out_07.png"] },
  { input: one, flags: ["-sep", "__", "-forcenum"], names: ["out_1.png"] },
])("retained pdftoppm names outputs for $flags", async ({ input, flags, names }) => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.pdf", input);
  for (const name of ["out__09.png", ...names]) await writeFuseFile(fs, `/${name}`, keep);
  const argumentValues = createCommandArguments(["-png", "-r", "72", ...flags, "in.pdf", "out"]);
  const result = await createPdftoppmCommand().execute({
    command: "pdftoppm", args: argumentValues.args, argumentValues, fs, cwd: "/",
    env: { TMPDIR: "/scratch" }, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write() { throw new Error("Unexpected stdout"); } },
    stderr: { async write() { throw new Error("Unexpected stderr"); } },
  });
  expect(result.exitCode).toBe(0);
  expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
  expect(await readFuseFile(fs, "/out__09.png")).toEqual(keep);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort())
    .toEqual(["in.pdf", "out__09.png", "scratch", ...names].sort());
  for (const name of names) expect(decodePng(await readFuseFile(fs, `/${name}`)))
    .toMatchObject({ width: 24, height: 16 });
});

test("buffered pdftoppm uses the first separator character", async () => {
  const files = new Map([["in.pdf", pages]]);
  expect(await runPdftoppmCli(["-png", "-r", "72", ...range, "-sep", "__", "in.pdf", "out"], files))
    .toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect([...files.keys()].sort()).toEqual(["in.pdf", "out_09.png", "out_10.png"]);
});
