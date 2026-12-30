import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createPdfdetachCommand, runPdfdetachCli, runPdfdetachCliSync } from "./index.js";
import references from "./fixtures/detach-order/references.json" with { type: "json" };

// Recorded with Poppler 24.02.0: exact listing, every numeric payload, and ASCII
// name selection. Poppler ignores catalog/page AF entries and visits only the
// embedded-file name tree followed by page annotations.
// The nested tree has two levels of Kids, ordered Limits, and reverse-allocated
// leaf objects. Preferred filenames (including UF) never define numeric order.
// The sorted/unsorted matching/crossed pairs retain Poppler 26.12.0 results,
// including nonconforming Names arrays emitted in insertion order.
// Distinct alpha/beta keys may share a filespec, a stream, or just payload bytes;
// all three entries must survive, including gamma's different final payload.
for (const mode of ["async", "sync", "retained"] as const) {
  for (const reference of references) {
    it(`${mode} preserves attachment order in ${reference.file}`, async () => {
      const input = new Uint8Array(readFileSync(new URL(`./fixtures/detach-order/${reference.file}`, import.meta.url)));
      const selections = [
        ["-list"], ["-saveall"],
        ["-save", String(reference.names.length + 1)],
        ...(reference.file.endsWith("-associated.pdf")
          ? ["z-catalog.txt", "a-catalog.txt", "z-page-af.txt", "a-page-af.txt"].map(name => ["-savefile", name]) : []),
        ...reference.names.map((_, index) => ["-save", String(index + 1)]),
        ...[...new Set(reference.names)].filter(name => [...name].every(char => char.charCodeAt(0) < 128))
          .map(name => ["-savefile", name]),
      ];
      for (const selection of selections) {
        const index = selection[0] === "-save" ? Number(selection[1]) - 1 : reference.names.indexOf(selection[1]!);
        const invalid = selection[0] === "-save" ? index >= reference.names.length : selection[0] === "-savefile" && index < 0;
        const expected = invalid
          ? { exitCode: 99, stdout: "", stderr: `Command Line Error: Invalid file ${selection[0] === "-save" ? "number" : "name"}\n` }
          : { exitCode: 0, stdout: selection[0] === "-list" ? reference.stdout : "", stderr: "" };
        const args = [...selection, "-o", "/saved", "/input.pdf"];
        const fs = createMemoryFuseFileSystem();
        try {
          await mkdirFusePath(fs, "/scratch");
          await writeFuseFile(fs, "/input.pdf", input);
          if (selection[0] === "-saveall") await mkdirFusePath(fs, "/saved");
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
          expected, selection.join(" "));
          if (invalid || selection[0] === "-list") {
            assert.deepEqual([...files.keys()], ["/input.pdf"]);
            await assert.rejects(readFuseFile(fs, "/saved"), { code: "ENOENT" });
          } else if (selection[0] === "-saveall") {
            const outputs = new Map(reference.names.map((name, i) => [name, reference.payloads[i]]));
            if (mode === "retained") assert.equal((await readFuseDirectory(fs, "/saved")).length, outputs.size);
            else assert.equal(files.size, outputs.size + 1);
            for (const [name, payload] of outputs) {
              const saved = mode === "retained" ? await readFuseFile(fs, `/saved/${name}`) : files.get(`/saved/${name}`);
              assert.deepEqual(saved, new TextEncoder().encode(payload));
            }
          } else {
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
