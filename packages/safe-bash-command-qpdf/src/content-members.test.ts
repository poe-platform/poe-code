import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfMemoryBudget, PdfRetainedDocument, PdfError } from "@poe-code/pdf-ast";
import fixtures from "./fixtures/content-members.json" with { type: "json" };
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// Recorded QPDF 11.9.0 output for null.pdf; intact.pdf checks cleanly.
const diagnostic = "ERROR: page 1: page object 3 0: item index 1 (from 0): ignoring non-stream in an array of streams\nqpdf: errors detected\n";
const clean = "No syntax or stream encoding errors found";

for (const route of ["command", "sync"] as const) {
  for (const [name, pdf] of Object.entries(fixtures)) {
    it(`${route}: validates ${name} page content members`, async () => {
      const input = new TextEncoder().encode(pdf);
      const files = new Map([["in.pdf", input], ["out.pdf", new TextEncoder().encode("KEEP")]]);
      const args = ["--check", "--warning-exit-0", "--no-warn", "in.pdf", "out.pdf"];
      const result = route === "command" ? await command(input, args) : runQpdfCliSync(args, files);
      const valid = ["intact", "single", "absent"].includes(name);
      assert.equal(result.exitCode, valid ? 0 : 2, result.stderr);
      assert.equal(result.stderr, valid ? "" : diagnostic);
      assert.equal(result.stdout.includes(clean), valid);
      assert.deepEqual(files.get("in.pdf"), input);
      assert.equal(new TextDecoder().decode(files.get("out.pdf")), "KEEP");
    });
  }
  it(`${route}: ordinary rewrites preserve the null content member`, async () => {
    const input = new TextEncoder().encode(fixtures.null);
    const files = new Map([["in.pdf", input]]);
    const args = ["in.pdf", "out.pdf", "--stream-data=preserve"];
    const result = route === "command" ? await command(input, args, files) : runQpdfCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = files.get("out.pdf")!;
    assert.ok(new TextDecoder().decode(output).includes("null"));
    const check = runQpdfCliSync(["--check", "out.pdf"], files);
    assert.equal(check.exitCode, 2, check.stderr);
    assert.ok(check.stderr.includes("item index 1 (from 0)"));
  });
}

it("async SDK rejects the malformed member and accepts the healthy control", async () => {
  for (const name of ["null", "intact"] as const) {
    const result = await runQpdfCli(["--check", "in.pdf"], new Map([["in.pdf", new TextEncoder().encode(fixtures[name])]]));
    assert.equal(result.exitCode, name === "null" ? 2 : 0);
    assert.equal(result.stderr, name === "null" ? diagnostic : "");
  }
});

for (const failure of ["limit", "cancel"] as const) {
  it(`retained member validation preserves ${failure} failures and cleans up`, async t => {
    const controller = new AbortController();
    const reason = failure === "limit" ? new PdfError("E_LIMIT", "content member limit") : new Error("cancel content member lookup");
    const lookup = PdfRetainedDocument.prototype.lookup;
    t.mock.method(PdfRetainedDocument.prototype, "lookup", function (this: PdfRetainedDocument, ...args: Parameters<typeof lookup>) {
      if (args[0]?.kind === "null") {
        if (failure === "cancel") controller.abort(reason);
        throw reason;
      }
      return lookup.apply(this, args);
    });
    await assert.rejects(command(new TextEncoder().encode(fixtures.null), ["--check", "in.pdf"], undefined, controller.signal), error => error === reason);
  });
}

async function command(input: Uint8Array, args: string[], output?: Map<string, Uint8Array>, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(64 << 20);
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", input);
  await writeFuseFile(fs, "/out.pdf", new TextEncoder().encode("KEEP"));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const status = await createQpdfCommand().execute({
      command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
      signal, memoryBudget, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
    });
    if (output) output.set("out.pdf", await readFuseFile(fs, "/out.pdf"));
    else assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.pdf")), "KEEP");
    return { ...status, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
  } finally {
    assert.equal(memoryBudget.liveBytes, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["in.pdf", "out.pdf", "scratch"]);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    if (!output) assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.pdf")), "KEEP");
    await fs.destroy();
  }
}
