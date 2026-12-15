import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createQpdfCommand, iterateQpdfPageRange, parseQpdfPageRange, runQpdfCli } from "./index.js";

for (const spec of ["1foo", "1.5", "r1foo", "1-3junk", "1-3:odd:even", "1-3-4"]) {
  it(`rejects the entire malformed numeric range ${spec}`, () => {
    assert.throws(() => parseQpdfPageRange(spec, 10), error => error instanceof Error && error.message.includes("invalid range syntax"));
    assert.throws(() => [...iterateQpdfPageRange(spec, 10)], error => error instanceof Error && error.message.includes("invalid range syntax"));
  });

  it(`preserves files when a page operation uses ${spec}`, async () => {
    const doc = PdfDocument.create();
    for (let page = 0; page < 10; page++) doc.addPage([100, 200]);
    const input = doc.save();
    const operations = [
      ["--empty", "--pages", "/in.pdf", spec, "--", "/out.pdf"],
      ["/in.pdf", "/out.pdf", `--rotate=+90:${spec}`],
      ...["overlay", "underlay"].flatMap(mode => ["from", "to", "repeat"].map(range =>
        ["/in.pdf", "/out.pdf", `--${mode}`, "/in.pdf", `--${range}=${spec}`, "--"])),
    ];
    for (const args of operations) for (const existing of [false, true]) {
      const files = new Map([["/in.pdf", input]]);
      if (existing) files.set("/out.pdf", input);
      const direct = await runQpdfCli(args, files);
      assert.equal(direct.exitCode, 2, JSON.stringify(args));
      assert.ok(direct.stderr.includes("invalid range syntax"), direct.stderr);
      assert.deepEqual(files.get("/out.pdf"), existing ? input : undefined);
      assert.deepEqual(files.get("/in.pdf"), input);

      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/in.pdf", input);
      if (existing) await writeFuseFile(fs, "/out.pdf", input);
      const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
      const result = await createQpdfCommand().execute({
        command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: {}, fs: fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() { assert.fail("Unexpected stdout"); } },
        stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } },
      });
      assert.equal(result.exitCode, 2, JSON.stringify(args));
      assert.ok(Buffer.concat(errors).toString().includes("invalid range syntax"));
      if (existing) assert.deepEqual(await readFuseFile(fs, "/out.pdf"), input);
      else await assert.rejects(statFusePath(fs, "/out.pdf"), { code: "ENOENT" });
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    }
  });
}

for (const [spec, expected] of [
  ["", []], [":odd", []], [":even", []], ["1-z", [1, 2, 3, 4, 5, 6]], ["z-1:even", [5, 3, 1]],
  ["1-3,2-5,x3", [1, 2, 3, 2, 4, 5]], ["1-3,x2,2,x1:even", [3]],
  ["1-3,2-5,x3,x4", [1, 2, 3, 2, 5]], ["1-3,2-5,x3:even", [2, 2, 5]],
  ["1-3,2-5,x3,3", [1, 2, 3, 2, 4, 5, 3]], ["1-3,x2", [1, 3]], ["r1-r4,xr2:odd", [6, 3]],
  ["1-z,x2-4", [1, 5, 6]], ["1-3,x2,2", [1, 3, 2]],
  ["1-z,x2-5:even", [6]], ["1-z,x2-5:odd", [1]], ["1,2-5:even", [2, 4]], ["1-z,2:odd", [1, 3, 5, 2]],
  ["r1-r3", [6, 5, 4]], ["1-z,x3:even", [2, 5]], ["z-1,x5-2:even", [1]], ["1,1,2:even", [1]], ["1,1,2", [1, 1, 2]],
] as const) it(`iterates range ${spec} with compatible ordering and exclusions`, () => {
  assert.deepEqual([...iterateQpdfPageRange(spec, 6)], [...expected]);
  assert.deepEqual(parseQpdfPageRange(spec, 6), [...expected]);
});

it("produces a prefix of a huge selection without expanding its pages", () => {
  const range = iterateQpdfPageRange("1-z,x2:even", 100000000);
  assert.deepEqual([range.next().value, range.next().value, range.next().value], [3, 5, 7]);
  range.return(undefined);
});

// Page identities recorded from QPDF 12.4.3 on a six-page document.
for (const [spec, expected] of [
  ["1-3,2-5,x3", [1, 2, 3, 2, 4, 5]], ["1-3,x2,2,x1:even", [3]],
  ["1-3,2-5,x3,x4", [1, 2, 3, 2, 5]], ["1-3,2-5,x3:even", [2, 2, 5]],
  ["1-3,2-5,x3,3", [1, 2, 3, 2, 4, 5, 3]], ["1-3,x2", [1, 3]],
  ["r1-r4,xr2:odd", [6, 3]], ["1,1,2:even", [1]], ["1-z,x2-5:even", [6]], ["1,1,2", [1, 1, 2]],
] as const) it(`limits page exclusions to their preceding inclusion group: ${spec}`, async () => {
  const input = readFileSync(new URL("./fixtures/exclusion-groups.pdf", import.meta.url));
  const args = spec === "1-z,x2-5:even"
    ? ["--empty", "--pages", "in.pdf", spec, "--", "out.pdf"]
    : ["in.pdf", "--pages", ".", spec, "--", "out.pdf"];
  const files = new Map([["in.pdf", input]]);
  const direct = await runQpdfCli(args, files);
  assert.equal(direct.exitCode, 0, direct.stderr);

  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", input);
  const carrier = createCommandArguments(args);
  const result = await createQpdfCommand().execute({
    command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("Unexpected stdout"); } },
    stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } },
  });
  assert.equal(result.exitCode, 0);
  for (const bytes of [files.get("out.pdf")!, await readFuseFile(fs, "/out.pdf")]) {
    const output = PdfDocument.load(bytes);
    const pages = output.getPages();
    assert.deepEqual(pages.map(page => page.getSize().width), expected.map(page => 200 + page));
    assert.deepEqual(output.extractText().trim().split(/\s+/), expected.flatMap(page => ["PAGE", String(page)]));
  }
  assert.deepEqual(files.get("in.pdf"), input);
  assert.ok(input.equals(await readFuseFile(fs, "/in.pdf")));
});

for (const spec of ["0", "r0", "7", "1-", "1, x2", "1, ,2", "1-z,2:odd,x1-3", "1:even,2-4"]) it(`preserves invalid range diagnostics for ${spec}`, () => {
  let expected: unknown; try { parseQpdfPageRange(spec, 6); } catch (error) { expected = error; }
  assert.ok(expected instanceof Error);
  assert.throws(() => [...iterateQpdfPageRange(spec, 6)], error => error instanceof Error && error.message === expected.message);
});

for (const [spec, expected] of [
  ["1-4:odd,2", undefined], ["1-4:even,1", undefined],
  ["1-4:odd,x1", undefined], ["1-4:even,x4", undefined],
  ["1-4:odd,", undefined], ["1-4:even,1:odd", undefined],
  ["1-4:odd", [1, 3]], ["1-4:even", [2, 4]],
  ["4-1", [4, 3, 2, 1]], ["1-4,x2", [1, 3, 4]], ["1,1,2", [1, 1, 2]],
] as const) it(`validates page selection before publishing output: ${spec}`, async () => {
  const doc = PdfDocument.create();
  for (let page = 1; page <= 4; page++) doc.addPage([100 + page, 200]);
  const input = doc.save();
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", input);
  for (const existing of [false, true]) {
    if (existing) await writeFuseFile(fs, "/out.pdf", input);
    const carrier = createCommandArguments(["--empty", "--pages", "in.pdf", spec, "--", "out.pdf"]);
    const errors: Uint8Array[] = [];
    const result = await createQpdfCommand().execute({
      command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("Unexpected stdout"); } },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } },
    });
    assert.equal(result.exitCode, expected ? 0 : 2, Buffer.concat(errors).toString());
    if (expected) {
      const output = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
      assert.deepEqual(output.getPages().map(page => page.getSize().width), expected.map(page => 100 + page));
    } else {
      assert.ok(Buffer.concat(errors).toString().includes("expected :even or :odd"));
      if (existing) assert.deepEqual(await readFuseFile(fs, "/out.pdf"), input);
      else await assert.rejects(statFusePath(fs, "/out.pdf"), { code: "ENOENT" });
    }
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
  }
});

for (const [spec, expected] of [
  [":odd", []], [":even", []], ["", [1, 2, 3, 4, 5, 6]],
  ["1-z,x2-5:even", [6]], ["1-z,x2-5:odd", [1]],
  ["1,2-5:even", [2, 4]], ["1-z:even", [2, 4, 6]],
] as const) for (const operation of ["select", "rotate"] as const) it(`applies terminal parity after all groups for ${operation}: ${spec}`, async () => {
  const doc = PdfDocument.create();
  for (let page = 1; page <= 6; page++) doc.addPage([100 + page, 200]);
  const input = doc.save();
  const args = operation === "select"
    ? ["--empty", "--pages", "/in.pdf", spec, "--", "/out.pdf"]
    : ["/in.pdf", "/out.pdf", `--rotate=+90:${spec}`];
  const files = new Map([["/in.pdf", input]]);
  const direct = await runQpdfCli(args, files);
  assert.equal(direct.exitCode, 0, direct.stderr);

  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", input);
  const carrier = createCommandArguments(args);
  const errors: Uint8Array[] = [];
  const result = await createQpdfCommand().execute({
    command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("Unexpected stdout"); } },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } },
  });
  assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
  for (const bytes of [files.get("/out.pdf")!, await readFuseFile(fs, "/out.pdf")]) {
    const pages = PdfDocument.load(bytes).getPages();
    if (operation === "select") {
      assert.deepEqual(pages.map(page => page.getSize().width), expected.map(page => 100 + page));
    } else {
      assert.deepEqual(pages.map(page => page.getRotation()),
        [1, 2, 3, 4, 5, 6].map(page => expected.some(selected => selected === page) ? 90 : 0));
    }
  }
  assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
});
