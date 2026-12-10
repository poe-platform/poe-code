import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// corkami/pocs 6d277c83efdceb6916ee8c6efe6ff0639cc6193f,
// pdf/syntax/whitespace/text-ws00max.pdf (941 bytes, SHA256
// 669ac1155b5d0fd828c1e8230ac031cab19a7aa16092ef158f74337970919685).
// canonical: native qpdf rewrite; missing-box: same-length MediaBox -> MediaBoo;
// inherited-box: canonical box moved to Pages; newline: original NUL -> LF;
// nul-valid: original with an explicit box. Native qpdf confirms the expectations.
for (const backend of ["sync", "async", "command"] as const) {
  for (const fixture of ["canonical", "missing-box", "inherited-box", "newline", "nul-valid"]) {
    for (const operation of ["check", "json=1", "json=2", "linearize", "copy"]) {
      it(`recovers missing MediaBox: ${backend}, ${fixture}, ${operation}`, async () => {
        const input = readFileSync(new URL(`./fixtures/${fixture}.pdf`, import.meta.url));
        for (const flags of [[], ["--no-warn"], ["--warning-exit-0"], ["--no-warn", "--warning-exit-0"]]) {
          const args = [...flags, ...(operation === "copy" ? [] : [`--${operation}`]), "in.pdf", ...(["copy", "linearize"].includes(operation) ? ["out.pdf"] : [])];
          const files = new Map<string, Uint8Array>([["in.pdf", input]]);
          let result, output: Uint8Array | undefined;
          if (backend === "command") {
            const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
            const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
            const status = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
              signal: new AbortController().signal, stdin: (async function* () {})(),
              stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
            result = { exitCode: status.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
            if (["copy", "linearize"].includes(operation)) output = await readFuseFile(fs, "/out.pdf");
            assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pdf")), input);
          } else {
            result = await (backend === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
            output = files.get("out.pdf");
          }
          const missing = ["missing-box", "newline"].includes(fixture), warns = missing && operation !== "copy";
          assert.equal(result.exitCode, warns && !flags.includes("--warning-exit-0") ? 3 : 0, result.stderr);
          if (warns && !flags.includes("--no-warn")) assert.ok(result.stderr.includes("MediaBox is undefined; setting to letter / ANSI A"), result.stderr);
          else assert.equal(result.stderr, "");
          if (operation === "check") assert.equal(result.stdout.includes("No syntax or stream encoding errors"), !warns);
          if (operation.startsWith("json")) {
            const json = JSON.parse(result.stdout);
            const objects = operation === "json=1" ? Object.values(json.objects) : Object.values(json.qpdf[1]).map((entry: unknown) => (entry as { value: unknown }).value);
            const page = objects.find((entry: unknown) => (entry as Record<string, unknown>)?.["/Type"] === "/Page") as Record<string, unknown>;
            assert.ok(page);
            if (missing) assert.deepEqual(page["/MediaBox"], [0, 0, 612, 792]);
          }
          if (output) {
            const original = PdfDocument.load(input), rewritten = PdfDocument.load(output);
            assert.deepEqual(rewritten.getPage(0).getMediaBox(), original.getPage(0).getMediaBox());
            if (missing && operation === "linearize") assert.ok(dictGet(rewritten.getPage(0).dict, "MediaBox"));
            if (flags.length === 0) assert.deepEqual(rewritten.renderPageToPng(0, { scale: 0.25 }), original.renderPageToPng(0, { scale: 0.25 }));
          }
        }
      });
    }
  }
}

for (const operation of ["json=1", "json=2", "linearize"]) {
  it(`preserves input encryption when repairing MediaBox for ${operation}`, async () => {
    const files = new Map<string, Uint8Array>([["in.pdf", readFileSync(new URL("./fixtures/missing-box.pdf", import.meta.url))]]);
    assert.equal(runQpdfCliSync(["in.pdf", "encrypted.pdf", "--encrypt", "reader", "owner", "256", "--"], files).exitCode, 0);
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", files.get("encrypted.pdf")!);
    const stdout: Uint8Array[] = [];
    const result = await createQpdfCommand().execute({ command: "qpdf", args: ["--password=reader", `--${operation}`, "in.pdf", ...(operation === "linearize" ? ["out.pdf"] : [])],
      cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write() {} } });
    assert.equal(result.exitCode, 3);
    if (operation === "linearize") {
      const output = await readFuseFile(fs, "/out.pdf");
      assert.throws(() => PdfDocument.load(output));
      assert.deepEqual(PdfDocument.load(output, { password: "reader" }).getPage(0).getMediaBox(), [0, 0, 612, 792]);
    } else assert.equal(JSON.parse(Buffer.concat(stdout).toString()).encrypt.encrypted, true);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
