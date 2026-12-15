import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createPdfdetachCommand, runPdfdetachCli, runPdfdetachCliSync } from "./index.js";
import references from "./fixtures/detach-order/references.json" with { type: "json" };

// Recorded with Poppler 24.02.0: exact listing, every numeric payload, and ASCII
// name selection. Poppler ignores AF; our existing extension visits catalog AF,
// then each page's AF before its annotations, deduplicating filespec references.
// The nested tree has two levels of Kids, ordered Limits, and reverse-allocated
// leaf objects. Preferred filenames (including UF) never define numeric order.
for (const mode of ["async", "sync", "retained"] as const) {
  for (const reference of references) {
    it(`${mode} preserves attachment order in ${reference.file}`, async () => {
      const input = new Uint8Array(readFileSync(new URL(`./fixtures/detach-order/${reference.file}`, import.meta.url)));
      const selections = [
        ["-list"],
        ...reference.names.map((_, index) => ["-save", String(index + 1)]),
        ...[...new Set(reference.names)].filter(name => [...name].every(char => char.charCodeAt(0) < 128))
          .map(name => ["-savefile", name]),
      ];
      for (const selection of selections) {
        const args = [...selection, "-o", "/saved", "/input.pdf"];
        const fs = createMemoryFuseFileSystem();
        try {
          await mkdirFusePath(fs, "/scratch");
          await writeFuseFile(fs, "/input.pdf", input);
          const files = new Map<string, Uint8Array>([["/input.pdf", input]]);
          const carrier = createCommandArguments(args);
          let stdout = "", stderr = "";
          const context = {
            command: "pdfdetach", args: carrier.args, argumentValues: carrier, fs, cwd: "/", env: { TMPDIR: "/scratch" },
            signal: new AbortController().signal, registerCleanup() {},
            stdin: { async *[Symbol.asyncIterator]() {} },
            stdout: { async write(data: Uint8Array) { stdout += new TextDecoder().decode(data); } },
            stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } },
          } as unknown as CommandContext;
          const result = mode === "retained" ? await createPdfdetachCommand().execute(context)
            : await (mode === "async" ? runPdfdetachCli : runPdfdetachCliSync)(args, files);
          assert.deepEqual({ ...result, stdout: "stdout" in result ? result.stdout : stdout,
            stderr: "stderr" in result ? result.stderr : stderr },
          { exitCode: 0, stdout: selection[0] === "-list" ? reference.stdout : "", stderr: "" }, selection.join(" "));
          if (selection[0] !== "-list") {
            const index = selection[0] === "-save" ? Number(selection[1]) - 1 : reference.names.indexOf(selection[1]!);
            const saved = mode === "retained" ? await readFuseFile(fs, "/saved") : files.get("/saved");
            assert.deepEqual(saved, new TextEncoder().encode(reference.payloads[index]), selection.join(" "));
          }
          assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
          assert.deepEqual(files.get("/input.pdf"), input);
          assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        } finally { await fs.destroy(); }
      }
    });
  }
}
