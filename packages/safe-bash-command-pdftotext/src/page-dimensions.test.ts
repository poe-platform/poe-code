import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

for (const route of ["retained", "async", "sync"]) {
  for (const mode of [["-xml"], ["-xml", "-noroundcoord"], ["-s"], ["-c"], ["-c", "-noframes"]]) {
    for (const [zoom, a4Width, a4Height, letterWidth, letterHeight] of [
      [undefined, 892, 1262, 918, 1188],
      [1, 595, 841, 612, 792],
    ] as const) {
      test(`pdftohtml truncates page dimensions (${route}, ${mode}, zoom=${zoom ?? "default"})`, async () => {
        const doc = PdfDocument.create();
        for (const size of [[595.28, 841.89], [595.28, 841.89], [612, 792]] as const) {
          doc.addPage(size).drawText("Page text", { x: 20.5, y: 700, size: 12 });
        }
        const input = doc.save();
        const args = [...mode, "-i", "-stdout", ...(zoom === undefined ? [] : ["-zoom", String(zoom)]), "/input.pdf"];
        const fs = createMemoryFuseFileSystem(), files = new Map([["/input.pdf", input]]);
        let stdout: string;
        if (route === "retained") {
          await writeFuseFile(fs, "/input.pdf", input);
          const output: Uint8Array[] = [], errors: Uint8Array[] = [];
          const carrier = createCommandArguments(args);
          const result = await createPdftohtmlCommand().execute({
            command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: {}, fs: fs,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { async write(chunk: Uint8Array) { output.push(chunk.slice()); } },
            stderr: { async write(chunk: Uint8Array) { errors.push(chunk.slice()); } }
          });
          assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
          assert.equal(Buffer.concat(errors).toString(), "");
          stdout = Buffer.concat(output).toString();
        } else {
          const result = route === "async" ? await runPdftohtmlCli(args, files) : runPdftohtmlCliSync(args, files);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          stdout = result.stdout;
        }
        for (const [page, width, height] of [[1, a4Width, a4Height], [2, a4Width, a4Height], [3, letterWidth, letterHeight]]) {
          let output = stdout;
          if (mode.includes("-c")) {
            const path = mode.includes("-noframes") ? "/input.html" : `/input-${page}.html`;
            output = new TextDecoder().decode(route === "retained" ? await readFuseFile(fs, path) : files.get(path));
          }
          if (mode.includes("-xml")) {
            assert.ok(output.includes(`<page number="${page}" position="absolute" top="0" left="0" height="${height}" width="${width}">`));
          } else {
            const dimensions = [...output.matchAll(/<div class="page"[^>]*width:([0-9]+)(?:pt|px);height:([0-9]+)(?:pt|px);/g)]
              .map(match => [Number(match[1]), Number(match[2])]);
            const pageIndex = mode.includes("-c") && !mode.includes("-noframes") ? 0 : page! - 1;
            assert.deepEqual(dimensions[pageIndex], [width, height]);
          }
          if (mode.includes("-xml")) {
            const left = mode.includes("-noroundcoord") ? (zoom === 1 ? "20.500000" : "30.750000") : (zoom === 1 ? "21" : "31");
            assert.ok(output.includes(`left="${left}"`));
          }
        }
      });
    }
  }
}
