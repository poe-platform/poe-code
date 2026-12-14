import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/html-page-links.pdf", import.meta.url)));
for (const route of ["retained", "async", "sync"]) {
  for (const mode of ["complex", "single", "noframes", "simple"]) {
    for (const [first, last] of [[1, 2], [1, 1], [2, 2]] as const) {
      test(`page annotation links resolve to emitted output (${route}, ${mode}, ${first}-${last})`, async () => {
        const flags = mode === "complex" ? ["-c"] : mode === "single" ? ["-s", "-noframes"] : mode === "noframes" ? ["-c", "-noframes"] : [];
        const args = [...flags, "-i", "-q", "-zoom", "1", "-f", String(first), "-l", String(last), "/input.pdf", "/exports/custom & report.html"];
        const files = new Map<string, Uint8Array>([["/input.pdf", input]]);
        if (route === "retained") {
          const fs = createMemoryFuseFileSystem();
          await writeFuseFile(fs, "/input.pdf", input); await mkdirFusePath(fs, "/exports");
          const carrier = createCommandArguments(args);
          const result = await createPdftohtmlCommand().execute({ command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
          assert.equal(result.exitCode, 0);
          assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
          for (const entry of await readFuseDirectory(fs, "/exports")) {
            const path = "/exports/" + new TextDecoder().decode(entry.name);
            files.set(path, await readFuseFile(fs, path));
          }
        } else {
          const result = route === "async" ? await runPdftohtmlCli(args, files) : runPdftohtmlCliSync(args, files);
          assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, "");
        }
        for (let page = first; page <= last; page++) {
          const path = `/exports/custom & report${mode === "complex" ? `-${page}` : mode === "simple" ? "s" : ""}.html`;
          const output = new TextDecoder().decode(files.get(path)), target = 3 - page;
          assert.ok(output.includes(`PAGE${page}LINK`), output);
          if (target < first || target > last) assert.ok(!output.includes('<a href='), output);
          else assert.ok(output.includes(`<a href="${mode === "complex" ? `custom &amp; report-${target}.html` : `#page${target}`}">PAGE${page}LINK</a>`), output);
        }
        // Validate content annotations and every frame/index navigation target.
        for (const [path, bytes] of files) {
          if (!path.endsWith(".html")) continue;
          const html = new TextDecoder().decode(bytes);
          for (const match of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
            const target = new URL(match[1]!.replaceAll("&amp;", "&"), `https://output.test${path}`);
            const targetPath = decodeURIComponent(target.pathname);
            assert.ok(files.has(targetPath), `${path} links to missing ${targetPath}`);
            if (target.hash) {
              const id = target.hash.slice(1), contents = new TextDecoder().decode(files.get(targetPath));
              assert.ok(contents.includes(`id="${id}"`) || contents.includes(`name=${id}>`), `${path} links to missing ${target.href}`);
            }
          }
        }
        if (mode === "complex") for (const page of [1, 2]) assert.equal(files.has(`/exports/custom & report-${page}.html`), page >= first && page <= last);
      });
    }
  }
}
