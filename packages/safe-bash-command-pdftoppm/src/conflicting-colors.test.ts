import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftoppmCommand, runPdftoppmCli, runPdftoppmCliSync } from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/conflicting-colors.pdf", import.meta.url)));
const existing = new TextEncoder().encode("KEEP");
// Recorded Poppler 24.02.0: both orders exit 99, print usage to stderr,
// emit no stdout, and preserve the input and seeded output.
const conflict = { exitCode: 99, stdout: "", stderr: "Usage: pdftoppm [options] [PDF-file [PPM-root]]\n" };

it.each([["-gray", "-mono"], ["-mono", "-gray"]])("rejects %s %s before replacing retained output", async (first, second) => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.pdf", input);
  await writeFuseFile(fs, "/page.png", existing);
  const argumentValues = createCommandArguments(["-png", "-r", "72", "-singlefile", first, second, "/input.pdf", "/page"]);
  const output: Uint8Array[] = [], errors: Uint8Array[] = [];
  try {
    const result = await createPdftoppmCommand().execute({
      command: "pdftoppm", args: argumentValues.args, argumentValues, fs, cwd: "/", env: { TMPDIR: "/scratch" },
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { output.push(bytes.slice()); } },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } }, registerCleanup() {},
    });
    expect({ exitCode: result.exitCode, stdout: Buffer.concat(output).toString(), stderr: Buffer.concat(errors).toString() }).toEqual(conflict);
    expect(await readFuseFile(fs, "/input.pdf")).toEqual(input);
    expect(await readFuseFile(fs, "/page.png")).toEqual(existing);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input.pdf", "page.png"]);
  } finally { await fs.destroy(); }
});

it("rejects conflicting colors through both buffered APIs", async () => {
  for (const run of [runPdftoppmCli, runPdftoppmCliSync]) {
    const files = new Map([["input.pdf", input], ["page.png", existing]]);
    expect(await run(["-png", "-singlefile", "-gray", "-mono", "input.pdf", "page"], files)).toEqual(conflict);
    expect(files).toEqual(new Map([["input.pdf", input], ["page.png", existing]]));
  }
});

it.each([[], ["-gray"], ["-mono"], ["-gray", "-gray"], ["-mono", "-mono"]].map(flags => ({ flags })))("keeps standalone and repeated color flags supported: $flags", async ({ flags }) => {
  const files = new Map([["input.pdf", input]]);
  expect(await runPdftoppmCli(["-png", "-r", "72", "-singlefile", ...flags, "input.pdf", "page"], files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  expect(files.get("page.png")?.slice(0, 8)).toEqual(Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10));
  expect(files.get("input.pdf")).toEqual(input);
});
