import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommands } from "./command.js";

test("command, plain-text and retained-block paths cannot eagerly load rendering or document readers", async () => {
  for (const entry of ["command", "retained-text", "retained-conversion", "retained-office-blocks"]) {
    const result = await build({
      entryPoints: [new URL(`./${entry}.ts`, import.meta.url).pathname],
      bundle: true, format: "esm", platform: "browser", write: false, metafile: true,
      logLevel: "silent"
    });
    const inputs = result.metafile!.inputs, eager = new Set<string>();
    function visit(path: string) {
      if (eager.has(path)) return;
      eager.add(path);
      for (const edge of inputs[path]?.imports ?? []) if (!edge.external && edge.kind !== "dynamic-import") visit(edge.path);
    }
    const entryPoint = Object.values(result.metafile!.outputs).find(output => output.entryPoint)?.entryPoint;
    assert.ok(entryPoint, "Bundled entry point is present");
    visit(entryPoint);
    for (const path of eager) assert.ok(!["/pdf-ast/", "/image-ast/", "/spreadsheet-engine/", "/safe-bash-command-pandoc/",
      "/retained-docx-text.ts", "/retained-xlsx.ts", "/retained-odt.ts", "/retained-rtf.ts", "/retained-pptx.ts",
      "/pdfa-font-data.ts", "/pdfa-cjk-data.ts", "/docx-run-size.ts", "/docx-character-rotation.ts",
      "/docx-small-caps.ts", "/docx-math.ts", "/docx-bidi.ts", "/docx-cell-lines.ts", "/docx-font-height.ts",
      "/docx-page-size.ts"].some(fragment => path.includes(fragment)), `Eager dependency: ${path}`);
  }
});

for (const command of createSofficeCommands()) test(`${command.name} handles light calls then DOCX and PDF conversion`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.txt", new TextEncoder().encode("abc\n"));
  async function run(args: string[]) {
    let stdout = "", stderr = "";
    const result = await command.execute({ command: command.name, fs, cwd: "/", env: {},
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { ...result, stdout, stderr };
  }
  assert.match((await run(["--version"])).stdout, /^LibreOffice 24/);
  assert.match((await run(["--help"])).stdout, /Usage: soffice/);
  assert.equal((await run(["--bad", "--help"])).exitCode, 1);
  assert.equal((await run(["--convert-to", "--version"])).exitCode, 1);
  assert.deepEqual(await run(["--cat", "/a.txt"]), { exitCode: 0, stdout: "abc\n\n", stderr: "" });
  assert.equal((await run(["--convert-to", "docx", "/a.txt"])).exitCode, 0);
  assert.equal((await run(["--convert-to", "pdf", "/a.docx"])).exitCode, 0);
  const { PdfDocument } = await import("@poe-code/pdf-ast");
  assert.match(PdfDocument.load(await readFuseFile(fs, "/a.pdf")).extractText(), /abc/);
});
