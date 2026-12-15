import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftocairoCommand, runPdftocairoCli, runPdftocairoCliSync, runPdftoppmCliSync } from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/cairo-levels.pdf", import.meta.url)));
const sentinel = new TextEncoder().encode("KEEP");
const formats = ["pdf", "ps", "eps", "svg"];
const names = ["/out", ...formats.map(format => `/out.${format}`)];

// Poppler 24.02 uses vector output operands verbatim; raster operands are prefixes.
for (const retained of [false, true]) {
  it.each(formats)(`uses exact %s filenames with retained=${retained}`, async format => {
    for (const output of ["/out", `/out.${format}`, "/out.custom", `/out.${format.toUpperCase()}`, "-", undefined]) {
      const files = new Map([["/input.bin", input], ...names.map(name => [name, sentinel] as const)]);
      const destination = output ?? `/input.bin.${format}`;
      if (destination !== "-") files.set(destination, sentinel);
      const args = [`-${format}`, "-f", "1", "-l", "1", "-r", "72", "/input.bin", ...(output === undefined ? [] : [output])];
      let bytes: Uint8Array;
      if (retained) {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch");
        for (const [name, data] of files) await writeFuseFile(fs, name, data);
        const argumentValues = createCommandArguments(args);
        const stdout: Uint8Array[] = [];
        let stderr = "";
        const result = await createPdftocairoCommand().execute({
          command: "pdftocairo", args: argumentValues.args, argumentValues,
          cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        });
        expect({ exitCode: result.exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
        bytes = destination === "-" ? new Uint8Array(Buffer.concat(stdout)) : await readFuseFile(fs, destination);
        if (destination !== "-") expect(stdout).toEqual([]);
        for (const [name, data] of files) if (name !== destination) expect(await readFuseFile(fs, name), name).toEqual(data);
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
        expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual([...files.keys()].map(name => name.slice(1)).concat("scratch").sort());
      } else {
        const before = new Map(files);
        const result = await runPdftocairoCli(args, files);
        expect({ exitCode: result.exitCode, stderr: result.stderr, stdout: result.stdout }).toEqual({ exitCode: 0, stderr: "", stdout: "" });
        bytes = destination === "-" ? result.stdoutBytes! : files.get(destination)!;
        for (const [name, data] of before) if (name !== destination) expect(files.get(name), name).toEqual(data);
        expect([...files.keys()]).toEqual([...before.keys()]);
      }
      expect(bytes.length).toBeGreaterThan(sentinel.length);
      if (format === "pdf") expect(PdfDocument.load(bytes).pageCount).toBe(1);
      else expect(new TextDecoder().decode(bytes)).toContain(format === "svg" ? "<svg" : "%%EOF");
    }
  });
}

it("keeps the sync wrapper and raster prefix naming", () => {
  const files = new Map([["in.pdf", input]]);
  expect(runPdftocairoCliSync(["-svg", "in.pdf", "out"], files).exitCode).toBe(0);
  expect(files.has("out")).toBe(true);
  for (const [run, flags, expected] of [
    [runPdftocairoCliSync, ["-png"], "raster-1.png"],
    [runPdftocairoCliSync, ["-png", "-singlefile"], "raster.png"],
    [runPdftoppmCliSync, ["-svg", "-singlefile"], "raster.svg"],
  ] as const) {
    expect(run([...flags, "-r", "72", "in.pdf", "raster"], files).exitCode).toBe(0);
    expect(files.has(expected)).toBe(true);
  }
});
