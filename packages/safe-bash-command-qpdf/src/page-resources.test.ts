import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// chromium/pdfium a84323421e94f484faca52dd9d027934eba42ab8:
// testing/resources/bug_890322.pdf (SHA256
// 6eb866f3f5e590d8652b9ef63c9b3950ab737c0614d4ef626ebb35e09d82f62e).
// Variants were created with native qpdf JSON edits.
for (const backend of ["sync", "async", "command"] as const) {
  for (const fixture of ["input", "invalid-resources", "null-resources", "resources", "inherited-resources"]) {
    for (const operation of ["check", "json=1", "json=2", "show-pages", "linearize", "qdf", "rotate=90", "flatten-annotations=all", "generate-appearances", "set-page-labels", "copy"]) {
      it(`recovers page Resources: ${backend}, ${fixture}, ${operation}`, async () => {
        const input = readFileSync(new URL(`./fixtures/page-resources/${fixture}.pdf`, import.meta.url));
        const originalInput = Buffer.from(input);
        for (const flags of [[], ["--no-warn"], ["--warning-exit-0"], ["--no-warn", "--warning-exit-0"]]) {
          const args = [...flags, ...(operation === "copy" ? [] : operation === "set-page-labels" ? ["--set-page-labels", "1:D", "--"] : [`--${operation}`]), "in.pdf", ...(!["check", "json=1", "json=2", "show-pages"].includes(operation) ? ["out.pdf"] : [])];
          const files = new Map<string, Uint8Array>([["in.pdf", input]]);
          let result, output: Uint8Array | undefined;
          if (backend === "command") {
            const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
            const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
            const status = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
              signal: new AbortController().signal, stdin: (async function* () {})(),
              stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
            result = { exitCode: status.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
            if (!["check", "json=1", "json=2", "show-pages"].includes(operation)) output = await readFuseFile(fs, "/out.pdf");
            assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pdf")), originalInput);
          } else {
            result = await (backend === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
            output = files.get("out.pdf");
            assert.deepEqual(files.get("in.pdf"), originalInput);
          }
          assert.deepEqual(input, originalInput);
          const missing = ["input", "invalid-resources", "null-resources"].includes(fixture), warns = missing && operation !== "copy";
          assert.equal(result.exitCode, warns && !flags.includes("--warning-exit-0") ? 3 : 0, result.stderr);
          if (warns && !flags.includes("--no-warn")) assert.ok(result.stderr.includes("Resources is missing or invalid; repairing"), result.stderr);
          else assert.equal(result.stderr, "");
          if (operation === "check") assert.equal(result.stdout.includes("No syntax or stream encoding errors"), !warns);
          if (operation.startsWith("json")) {
            const json = JSON.parse(result.stdout);
            const objects = operation === "json=1" ? Object.values(json.objects) : Object.values(json.qpdf[1]).map((entry: unknown) => (entry as { value: unknown }).value);
            const page = objects.find((entry: unknown) => (entry as Record<string, unknown>)?.["/Type"] === "/Page") as Record<string, unknown>;
            assert.ok(page);
            if (fixture !== "inherited-resources") assert.deepEqual(page["/Resources"], {});
            else assert.equal(page["/Resources"], undefined);
          }
          if (output) {
            const original = PdfDocument.load(input), rewritten = PdfDocument.load(output);
            assert.deepEqual(rewritten.getPage(0).getMediaBox(), original.getPage(0).getMediaBox());
            if (operation === "set-page-labels") {
              const catalog = rewritten.cos.resolveDict(rewritten.cos.rootRef)!;
              const labels = rewritten.cos.resolveDict(dictGet(catalog, "PageLabels"))!;
              const nums = rewritten.cos.resolveArray(dictGet(labels, "Nums"))!;
              assert.equal(nums.items.length, 2);
              const start = nums.items[0], style = dictGet(rewritten.cos.resolveDict(nums.items[1])!, "S");
              assert.equal(start?.kind === "number" && start.value, 0);
              assert.equal(style?.kind === "name" && style.decoded, "D");
            }
            if (missing && operation !== "copy") assert.equal(dictGet(rewritten.getPage(0).dict, "Resources")?.kind, "dict");
          }
        }
      });
    }
  }
}
