import assert from "node:assert/strict";
import { afterEach, it, vi } from "vitest";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfRetainedDocument, PdfMemoryBudget } from "../packages/pdf-ast/src/index.js";
import generationFixtures from "../packages/pdf-ast/src/fixtures/xref-stale-generation.json" with { type: "json" };
import fixtures from "../packages/pdf-ast/src/fixtures/xref-cycles.json" with { type: "json" };
const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-qpdf/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createQpdfCommand, runQpdfCli, runQpdfCliSync } = await import("../packages/safe-bash-command-qpdf/src/index.js");
afterEach(() => vi.restoreAllMocks());

// Recorded QPDF 12.4.2: all three Prev cycles reconstruct with exit 3;
// warning-exit-0 changes that to 0. Both acyclic controls are clean.
for (const route of ["command", "sync"] as const) {
  for (const [name, pdf] of Object.entries(fixtures)) {
    for (const mode of ["rewrite", "select", "check"] as const) {
      it(`${route}: ${mode} recovers ${name}`, async () => {
        const input = new TextEncoder().encode(pdf);
        const damaged = name !== "loop-acyclic-control" && name !== "incremental-shadow-old-entry";
        const args = mode === "check" ? ["--check", "in.pdf"] : mode === "select" ? ["in.pdf", "--pages", ".", "1", "--", "out.pdf"] : ["in.pdf", "out.pdf"];
        for (const flag of [[], ["--warning-exit-0"]]) {
          const files = new Map([["in.pdf", input], ["out.pdf", new TextEncoder().encode("KEEP")]]);
          const result = route === "command" ? await command(input, [...flag, ...args], files) : runQpdfCliSync([...flag, ...args], files);
          assert.equal(result.exitCode, damaged && flag.length === 0 ? 3 : 0, result.stderr);
          assert.equal(result.stderr.includes("loop detected following xref tables"), damaged, result.stderr);
          assert.equal(result.stderr.includes("reconstructing cross-reference table"), damaged, result.stderr);
          assert.equal(result.stdout.includes("No syntax or stream encoding errors"), mode === "check" && !damaged);
          assert.deepEqual(files.get("in.pdf"), input);
          if (mode === "check") continue;
          const output = files.get("out.pdf")!;
          const document = PdfDocument.load(output, { recovery: "strict" });
          assert.equal(document.getPageCount(), 1);
          const page = document.getPage(0);
          assert.deepEqual(page.getMediaBox(), [0, 0, 240, 150]);
          const content = runQpdfCliSync(["out.pdf", "--show-pages", "--with-images"], files);
          assert.equal(content.exitCode, 0, content.stderr);
          const expected = name === "incremental-shadow-old-entry" ? "ORIGINAL CONTENT" : "UPDATED CONTENT";
          const decoded = runQpdfCliSync(["out.pdf", "decoded.pdf", "--stream-data=uncompress"], files);
          assert.equal(decoded.exitCode, 0, decoded.stderr);
          const text = new TextDecoder().decode(files.get("decoded.pdf"));
          assert.ok(text.includes(`(${expected})`), text);
          assert.ok(text.includes(expected === "UPDATED CONTENT" ? "0.7 0.1 0 rg 20 20 100 30 re f" : "0 0.3 0.7 rg 20 20 100 30 re f"));
          assert.equal(runQpdfCliSync(["--check", "out.pdf"], files).exitCode, 0);
        }
      });
    }
  }
}

it("async buffered API repairs a sparse cycle", async () => {
  const files = new Map([["in.pdf", new TextEncoder().encode(fixtures["loop-self-sparse"])]]);
  const result = await runQpdfCli(["in.pdf", "out.pdf"], files);
  assert.equal(result.exitCode, 3, result.stderr);
  assert.ok(result.stderr.includes("loop detected following xref tables"));
  assert.equal(runQpdfCliSync(["--check", "out.pdf"], files).exitCode, 0);
});

async function command(input: Uint8Array, args: string[], files: Map<string, Uint8Array>, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", input);
  await writeFuseFile(fs, "/out.pdf", new TextEncoder().encode("KEEP"));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
  let completed = false;
  try {
    const status = await createQpdfCommand().execute({
      command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal, memoryBudget,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
    });
    files.set("out.pdf", await readFuseFile(fs, "/out.pdf"));
    completed = status.exitCode === 0 || status.exitCode === 3;
    return { ...status, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
  } finally {
    assert.equal(memoryBudget.liveBytes, 0);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    if (!completed) assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.pdf")), "KEEP");
  }
}

it("revision limits remain fatal with warning-exit-0 and preserve the destination", async () => {
  const open = PdfRetainedDocument.open;
  vi.spyOn(PdfRetainedDocument, "open").mockImplementation((...[source, storage, options]: Parameters<typeof open>) => open.call(PdfRetainedDocument, source, storage, { ...options, xref: { ...options?.xref, maxRevisions: 1 } }));
  await assert.rejects(command(new TextEncoder().encode(fixtures["loop-two-revisions"]), ["--warning-exit-0", "in.pdf", "out.pdf"], new Map()), { code: "E_LIMIT" });
});

it("cancellation during reconstruction preserves the destination and releases scratch", async () => {
  const controller = new AbortController(), reason = new Error("cancel xref recovery");
  const open = PdfRetainedDocument.open;
  vi.spyOn(PdfRetainedDocument, "open").mockImplementation((...[source, storage, options]: Parameters<typeof open>) => open.call(PdfRetainedDocument, source, storage, {
    ...options, onWarning(message) { options?.onWarning?.(message); if (message.includes("reconstructing")) controller.abort(reason); }
  }));
  await assert.rejects(command(new TextEncoder().encode(fixtures["loop-self-sparse"]), ["--warning-exit-0", "in.pdf", "out.pdf"], new Map(), controller.signal), error => error === reason);
});

for (const run of [runQpdfCliSync, runQpdfCli]) {
  it(`${run.name}: memory refusal cannot be suppressed by warning-exit-0`, async () => {
    const input = new TextEncoder().encode(fixtures["loop-self-sparse"]);
    const sentinel = new TextEncoder().encode("KEEP");
    const files = new Map([["in.pdf", input], ["out.pdf", sentinel]]);
    const memoryBudget = new PdfMemoryBudget(512);
    const args = ["--warning-exit-0", "in.pdf", "out.pdf"];
    try {
      const result = run === runQpdfCliSync ? runQpdfCliSync(args, files, { memoryBudget }) : await runQpdfCli(args, files, undefined, undefined, { memoryBudget });
      assert.equal(result.exitCode, 2, result.stderr);
    } catch (error) { assert.equal((error as { code?: string }).code, "E_LIMIT"); }
    assert.deepEqual(files.get("in.pdf"), input);
    assert.deepEqual(files.get("out.pdf"), sentinel);
    assert.equal(memoryBudget.liveBytes, 0);
  });
}

// Recorded QPDF 12.4.3: reconstruct stale generation membership, warn, and
// retain all three Info fields and the unchanged page (control exits cleanly).
for (const [name, pdf] of Object.entries(generationFixtures)) {
  it(`retained command preserves metadata while rewriting ${name} generations`, async () => {
    const input = new TextEncoder().encode(pdf), files = new Map<string, Uint8Array>();
    const result = await command(input, ["in.pdf", "--stream-data=preserve", "out.pdf"], files);
    assert.equal(result.exitCode, name === "consistent" ? 0 : 3, result.stderr);
    const output = PdfDocument.load(files.get("out.pdf")!, { recovery: "strict" });
    assert.equal(output.cos.getInfoString("Title"), "Final invoice 138");
    assert.equal(output.cos.getInfoString("Subject"), "Reused metadata object generation one");
    assert.equal(output.cos.getInfoString("Author"), "PDF audit");
    const expected = PdfDocument.load(input);
    assert.equal(output.getPageCount(), 1);
    assert.deepEqual(output.getPage(0).evaluateDisplayList(), expected.getPage(0).evaluateDisplayList());
  });
}
