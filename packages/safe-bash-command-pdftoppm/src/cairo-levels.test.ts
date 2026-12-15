import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftocairoCommand, runPdftocairoCli, runPdftocairoCliSync } from "./index.js";
import cases from "./fixtures/cairo-levels.json" with { type: "json" };

// Recorded with Poppler 24.02.0; no reference executable is needed by the tests.
const input = new Uint8Array(readFileSync(new URL("./fixtures/cairo-levels.pdf", import.meta.url)));
const sentinel = new TextEncoder().encode("KEEP");

it.each(cases)("validates PostScript levels before touching files: $args", async ({ args, output, exitCode, stderr }) => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", input);
  await writeFuseFile(fs, `/${output}`, sentinel);
  const argumentValues = createCommandArguments(args);
  let actualStderr = "", stdout = "";
  const result = await createPdftocairoCommand().execute({
    command: "pdftocairo", args: argumentValues.args, argumentValues,
    cwd: "/", env: { TMPDIR: "/scratch" }, fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { actualStderr += new TextDecoder().decode(bytes); } },
  });
  expect({ exitCode: result.exitCode, stderr: actualStderr, stdout }).toEqual({ exitCode, stderr, stdout: "" });
  expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
  const bytes = await readFuseFile(fs, `/${output}`);
  if (exitCode) expect(bytes).toEqual(sentinel);
  else {
    expect(bytes.length).toBeGreaterThan(sentinel.length);
    if (args[0] === "-ps" || args[0] === "-eps") {
      expect(new TextDecoder().decode(bytes)).toContain("%%EOF");
    }
  }
});

for (const run of [runPdftocairoCli, runPdftocairoCliSync]) {
  it(`${run.name} shares level validation and preserves buffered files`, async () => {
    for (const flags of [["-level2", "-level3"], ["-level3", "-level2"], ["-level3"]]) {
      const files = new Map([["in.pdf", input], ["out.ps", sentinel]]);
      const result = await run(["-ps", "-r", "72", ...flags, "in.pdf", "out.ps"], files);
      expect(result).toEqual({
        exitCode: flags.length === 2 ? 99 : 0, stdout: "",
        stderr: flags.length === 2 ? "Error: use only one of the 'level' options.\n" : "",
      });
      expect(files.get("in.pdf")).toEqual(input);
      if (flags.length === 2) expect(files.get("out.ps")).toEqual(sentinel);
      else expect(files.get("out.ps")!.length).toBeGreaterThan(sentinel.length);
    }
  });
}
