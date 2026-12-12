import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";

for (const fixture of ["odt-txt-two-paragraphs", "odt-body-page"]) {
  for (const api of ["sync", "async", "command"]) {
    for (const filter of ["txt", "txt:txt_Export"]) {
      it(`${api} ${fixture} ${filter} exports the selected UTF-8 signature`, async () => {
        const input = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.odt`, import.meta.url)));
        const path = `/${fixture}.odt`, outputPath = `/output/${fixture}.txt`;
        const args = ["--headless", "--convert-to", filter, "--outdir", "/output", path];
        let output: Uint8Array;
        if (api === "command") {
          const fs = createMemoryFuseFileSystem();
          try {
            await writeFuseFile(fs, path, input);
            const result = await createSofficeCommand().execute({
              command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
              signal: new AbortController().signal, stdin: toByteSource(""),
              stdout: { async write() {} },
              stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
            });
            assert.equal(result.exitCode, 0);
            output = await readFuseFile(fs, outputPath);
            assert.deepEqual(await readFuseFile(fs, path), input);
          } finally { await fs.destroy(); }
        } else {
          const files = new Map([[path, input.slice()]]);
          const result = api === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
          assert.equal(result.exitCode, 0, result.stderr);
          output = files.get(outputPath)!;
          assert.deepEqual(files.get(path), input);
        }
        const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(output);
        assert.equal(text.startsWith("\uFEFF"), filter === "txt");
        assert.ok(!text.startsWith("\uFEFF\uFEFF"));
        for (const word of fixture === "odt-txt-two-paragraphs" ? ["Alpha", "Beta"] : ["Page:"]) {
          assert.ok(text.includes(word));
        }
      });
    }
  }
}
