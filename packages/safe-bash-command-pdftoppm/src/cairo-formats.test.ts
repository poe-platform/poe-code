import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftocairoCommand, runPdftocairoCli, runPdftocairoCliSync, runPdftoppmCliSync } from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/cairo-levels.pdf", import.meta.url)));
const sentinel = new TextEncoder().encode("KEEP");
const formats = ["-png", "-jpeg", "-tiff", "-ps", "-eps", "-pdf", "-svg"];
const destinations = ["/out", ...["png", "jpg", "tif", "ps", "eps", "pdf", "svg", "ppm"].flatMap(ext => [`/out.${ext}`, `/out-1.${ext}`])];
// Diagnostics recorded with Poppler 24.02.0, including its historical format lists.
const missing = "Error: one of the output format options (-png, -jpeg, -ps, -eps, -pdf, -print, -printdlg, -svg) must be used.\n";
const conflicting = "Error: use only one of the output format options (-png, -jpeg, -ps, -eps, -pdf, -printdlg, -print, -svg).\n";
const invalid = [[], ...formats.flatMap(first => formats.filter(second => first !== second).map(second => [first, second])), ["-png", "-jpeg", "-png"]];

it("rejects missing or conflicting Cairo formats before reading stdin or publishing files or stdout", async () => {
  for (const flags of invalid) {
    for (const output of ["/out", "-"]) {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch");
      await writeFuseFile(fs, "/in.pdf", input);
      for (const path of destinations) await writeFuseFile(fs, path, sentinel);
      const argumentValues = createCommandArguments(["-r", "72", ...flags, output === "-" ? "-" : "/in.pdf", output]);
      let stderr = "", stdout = "";
      const result = await createPdftocairoCommand().execute({
        command: "pdftocairo", args: argumentValues.args, argumentValues,
        cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        stdin: (async function* () { yield await Promise.reject(new Error("invalid format must not read stdin")); })(),
        signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      expect({ exitCode: result.exitCode, stdout, stderr }, flags.join(" ")).toEqual({ exitCode: 99, stdout: "", stderr: flags.length ? conflicting : missing });
      for (const path of destinations) expect(await readFuseFile(fs, path)).toEqual(sentinel);
      expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
    }
  }
});

it.each(formats)("accepts standalone and repeated %s with identical output", async format => {
  const outputs: Map<string, Uint8Array>[] = [];
  for (const flags of [[format], [format, format]]) {
    const files = new Map([["in.pdf", input]]);
    expect(await runPdftocairoCli(["-r", "72", ...flags, "in.pdf", "out"], files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(files.size).toBeGreaterThan(1);
    outputs.push(files);
  }
  expect(outputs[0]).toEqual(outputs[1]);
});

for (const run of [runPdftocairoCli, runPdftocairoCliSync]) {
  it(`${run.name} validates formats in buffered calls and accepts JPEG aliases`, async () => {
    for (const flags of [[], ["-png", "-pdf"]]) {
      const files = new Map([["in.pdf", input], ["out.pdf", sentinel]]);
      expect(await run([...flags, "in.pdf", "out"], files)).toEqual({ exitCode: 99, stdout: "", stderr: flags.length ? conflicting : missing });
      expect(files).toEqual(new Map([["in.pdf", input], ["out.pdf", sentinel]]));
    }
    expect((await run(["-jpeg", "-jpg", "-r", "72", "in.pdf", "out"], new Map([["in.pdf", input]]))).exitCode).toBe(0);
    expect((await run(["--help"], new Map())).exitCode).toBe(0);
    expect((await run(["--version"], new Map())).exitCode).toBe(0);
  });
}

it("preserves pdftoppm defaults and format precedence", () => {
  for (const flags of [[], ["-jpeg", "-png"]]) {
    const files = new Map([["in.pdf", input]]);
    expect(runPdftoppmCliSync(["-r", "72", ...flags, "in.pdf", "out"], files).exitCode).toBe(0);
    expect(files.has(flags.length ? "out-1.png" : "out-1.ppm")).toBe(true);
  }
});
