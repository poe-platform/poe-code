import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

for (const fixture of ["tagged-table", "tagged-table-xref-fixed", "tagged-table-clean"])
  for (const route of ["command", "async", "sync"])
    for (const noframes of [false, true]) {
      test(`flowing HTML keeps complete table cells in row order (${fixture}, ${route}, noframes=${noframes})`, async () => {
        const input = readFileSync(new URL(`./fixtures/${fixture}.pdf`, import.meta.url));
        const original = input.slice();
        const args = [...(noframes ? ["-noframes"] : []), "-q", "/input.pdf", "/result.html"];
        const output = noframes ? "/result.html" : "/results.html";
        let html: string;
        if (route === "command") {
          const fs = createMemoryFuseFileSystem();
          await writeFuseFile(fs, "/input.pdf", input);
          const carrier = createCommandArguments(args);
          const result = await createPdftohtmlCommand().execute({
            command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } },
          });
          assert.equal(result.exitCode, 0);
          assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
          assert.deepEqual(await readFuseFile(fs, "/input.pdf"), new Uint8Array(original));
          html = new TextDecoder().decode(await readFuseFile(fs, output));
        } else {
          const files = new Map<string, Uint8Array>([["/input.pdf", input]]);
          const result = route === "async" ? await runPdftohtmlCli(args, files) : runPdftohtmlCliSync(args, files);
          assert.equal(result.exitCode, 0);
          assert.equal(result.stderr, "");
          assert.deepEqual(files.get("/input.pdf"), original);
          html = new TextDecoder().decode(files.get(output)!);
        }
        // Compare complete br-delimited cells, joining the heading's font runs.
        const cells = html.split("<br/>").map(part => part.replaceAll(/<[^>]*>/g, "").trim()).filter(part => part.startsWith("THead-") || part.startsWith("TBody"));
        assert.deepEqual(cells, ["THead-TR-TH", "THead-TR-TH", "TBody-TR-TH", "TBody-TR-TD", "TBody-TR-TH", "TBody-TR-TD", "TBody-TR-TH", "TBody-TR-TD"]);
        assert.ok(html.includes("<b>Test Document</b><br/>"));
        assert.ok(html.includes("<i>Table 1: Test table</i><br/>"));
        assert.ok(html.includes("<b>T</b><b>Body</b><b>-TR-TH</b><br/>"));
        for (const title of ["7.2-15 Table", "Reading order of Table is good", "Expected result: pass"]) assert.ok(html.includes(title));
      });
    }
