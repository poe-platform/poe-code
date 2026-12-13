import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfRetainedDocument } from "@poe-code/pdf-ast";
import fixtures from "./fixtures/page-tree-cycles.json" with { type: "json" };
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// Recorded QPDF 11.9.0: the three Kids cycles exit 2 with this diagnostic;
// empty and ordinary page trees exit 0. No native process runs in these tests.
for (const route of ["command", "sync"] as const) {
  for (const [name, encoded] of Object.entries(fixtures)) {
    it(`${route}: --check diagnoses ${name} page tree`, async () => {
      const input = new Uint8Array(Buffer.from(encoded, "base64"));
      const args = ["--check", "--warning-exit-0", "--no-warn", "in.pdf"];
      const result = route === "command" ? await command(input, args) : runQpdfCliSync(args, new Map([["in.pdf", input]]));
      const valid = name === "empty" || name === "valid";
      assert.equal(result.exitCode, valid ? 0 : 2, result.stderr);
      assert.equal(result.stdout.includes("No syntax or stream encoding errors"), valid);
      assert.equal(result.stderr, valid ? "" : "qpdf: in.pdf: Loop detected in /Pages structure (getAllPages)\n");
    });
  }
}

it("async SDK reports page-tree cycles and still checks a valid document", async () => {
  for (const name of ["self", "valid"] as const) {
    const result = await runQpdfCli(["--check", "in.pdf"], new Map([["in.pdf", Buffer.from(fixtures[name], "base64")]]));
    assert.equal(result.exitCode, name === "self" ? 2 : 0);
  }
});

async function command(input: Uint8Array, args: string[], signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const status = await createQpdfCommand().execute({
      command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
    });
    return { ...status, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
  } finally {
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
  }
}

function inheritedTree(depth: number, repeated = false): Uint8Array {
  const firstPage = depth + 2, resources = depth + 4;
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>"];
  for (let i = 0; i < depth; i++) {
    const next = i + 3;
    const kids = i === depth - 1 ? `${firstPage} 0 R ${firstPage + 1} 0 R` : `${next} 0 R${repeated ? ` ${next} 0 R` : ""}`;
    objects.push(`<< /Type /Pages /Count 2 /Kids [${kids}] ${i === 0 ? `/MediaBox [0 0 200 100] /Resources ${resources} 0 R` : `/Parent ${i + 1} 0 R`} >>`);
  }
  objects.push(...[0, 1].map(() => `<< /Type /Page /Parent ${depth + 1} 0 R /Resources ${resources} 0 R >>`));
  objects.push("<< >>");
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const [index, object] of objects.entries()) { offsets.push(pdf.length); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; }
  const xref = pdf.length;
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

for (const route of ["command", "sync"] as const) {
  for (const repeated of [false, true]) {
    it(`${route}: checks deep inheritance and shared resources, repeated branches=${repeated}`, async () => {
      const input = inheritedTree(64, repeated), args = ["--check", "in.pdf"];
      const result = route === "command" ? await command(input, args) : runQpdfCliSync(args, new Map([["in.pdf", input]]));
      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(result.stdout.includes("No syntax or stream encoding errors"));
    });
  }
  for (const args of [["--show-npages", "in.pdf"], ["in.pdf", "out.pdf"]]) {
    it(`${route}: cycle validation leaves ${args[0]} behavior unchanged`, async () => {
      const input = new Uint8Array(Buffer.from(fixtures.self, "base64"));
      const result = route === "command" ? await command(input, args) : runQpdfCliSync(args, new Map([["in.pdf", input]]));
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
    });
  }
}

for (const limits of [{ maxPageTreeDepth: 8 }, { maxTraversalStagingBytes: 0 }]) {
  it(`preserves configured page-tree limit ${JSON.stringify(limits)}`, async t => {
    const open = PdfRetainedDocument.open;
    t.mock.method(PdfRetainedDocument, "open", (...[source, storage, options]: Parameters<typeof open>) => open.call(PdfRetainedDocument, source, storage, { ...options, ...limits }));
    await assert.rejects(command(inheritedTree(64), ["--check", "in.pdf"]), { code: "E_LIMIT" });
  });
}

it("cancels a retained page-tree check and releases scratch storage", async t => {
  const controller = new AbortController(), reason = new Error("cancel page-tree check");
  const lookup = PdfRetainedDocument.prototype.lookup;
  let lookups = 0;
  t.mock.method(PdfRetainedDocument.prototype, "lookup", function (this: PdfRetainedDocument, ...args: Parameters<typeof lookup>) {
    if (++lookups === 40) controller.abort(reason);
    return lookup.apply(this, args);
  });
  await assert.rejects(command(inheritedTree(64), ["--check", "in.pdf"], controller.signal), error => error === reason);
});
