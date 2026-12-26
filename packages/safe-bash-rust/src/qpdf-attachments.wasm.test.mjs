import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {createRustWasmBash} from "./index.js";

const {cases} = JSON.parse(readFileSync(new URL("../tests/fixtures/attachment-inspection.json", import.meta.url), "utf8"));
const fixtures = JSON.parse(readFileSync(new URL("../tests/fixtures/qpdf-attachment-parity.json", import.meta.url), "utf8"));
// Recorded QPDF 12.4.3 reports for the unchanged inspection inputs.
for (const fixture of fixtures) test(`qpdf attachments match native QPDF: ${fixture.name}/${fixture.flags}`, async () => {
  const bytes = Buffer.from(cases[fixture.name].pdf, "base64");
  const bash = await createRustWasmBash({forceNative: true, cwd: "/", files: {"/in.pdf": bytes}});
  try {
    const script = `qpdf in.pdf ${fixture.flags}`;
    const result = await bash.exec(script);
    assert.deepEqual([result.exitCode, result.stderr, Buffer.from(result.stdoutBytes)],
      [fixture.status, fixture.stderr, Buffer.from(fixture.stdout, "base64")]);
    const quiet = await bash.exec(`${script} --warning-exit-0`);
    assert.deepEqual([quiet.exitCode, quiet.stderr, quiet.stdoutBytes],
      [fixture.status === 3 ? 0 : fixture.status, result.stderr, result.stdoutBytes]);
    const limit = result.stdoutBytes.length + Buffer.byteLength(result.stderr);
    if (limit > 1) {
      const exact = await bash.exec(script, {limits: {maxOutputBytes: limit}});
      assert.deepEqual([exact.exitCode, exact.stderr, exact.stdoutBytes],
        [result.exitCode, result.stderr, result.stdoutBytes]);
      const diagnostic = "qpdf: output byte limit exceeded\n";
      if (Buffer.byteLength(diagnostic) <= limit - 1) {
        const bounded = await bash.exec(script, {limits: {maxOutputBytes: limit - 1}});
        assert.deepEqual([bounded.exitCode, bounded.stdout, bounded.stderr], [2, "", diagnostic]);
        assert.deepEqual(bounded.stdoutBytes, new Uint8Array());
        assert.ok(bounded.stdoutBytes.length + Buffer.byteLength(bounded.stderr) <= limit - 1);
      } else {
        await assert.rejects(bash.exec(script, {limits: {maxOutputBytes: limit - 1}}),
          {name: "ShellLimitError", limit: "maxOutputBytes"});
      }
    }
    assert.deepEqual(await readFuseFile(bash.fs, "/in.pdf"), new Uint8Array(bytes));
  } finally {await bash.dispose();}
});

for (const reference of ["3", "9", "0"]) test(`qpdf ignores invalid duplicate attachment reference ${reference}`, async () => {
  const bytes = Buffer.from(cases.duplicates.pdf, "base64");
  const offset = bytes.indexOf("/F 4 0 R");
  assert.notEqual(offset, -1);
  bytes[offset + 3] = reference.charCodeAt(0);
  const bash = await createRustWasmBash({forceNative: true, cwd: "/", files: {"/in.pdf": bytes}});
  try {
    for (const [flags, status, stdout, stderr] of [
      ["--list-attachments", 3, "alpha -> 8,0\n", "qpdf: operation succeeded with warnings\n"],
      ["--show-attachment=alpha", 3, "XYZ", "qpdf: operation succeeded with warnings\n"],
      ["--show-attachment=actual.bin", 2, "", "qpdf: attachment actual.bin not found\n"],
    ]) {
      const result = await bash.exec(`qpdf in.pdf ${flags}`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [status, stdout,
        "WARNING: in.pdf (Name/Number tree node (object 6)): attempting to repair after error: in.pdf (Name/Number tree node (object 6)): keys are not sorted in validate\n" + stderr]);
    }
    assert.deepEqual(await readFuseFile(bash.fs, "/in.pdf"), new Uint8Array(bytes));
  } finally {await bash.dispose();}
});

test("qpdf recovers attachments when an unused duplicate object is missing", async () => {
  const bytes = Buffer.from(cases.duplicates.pdf, "base64");
  const offset = bytes.indexOf("4 0 obj");
  assert.notEqual(offset, -1);
  bytes[offset] = "X".charCodeAt(0);
  const bash = await createRustWasmBash({forceNative: true, cwd: "/", files: {"/in.pdf": bytes}});
  try {
    for (const [flags, status, stdout, diagnostic] of [
      ["--list-attachments", 3, "alpha -> 8,0\n", "qpdf: operation succeeded with warnings\n"],
      ["--show-attachment=alpha", 3, "XYZ", "qpdf: operation succeeded with warnings\n"],
      ["--show-attachment=actual.bin", 2, "", "qpdf: attachment actual.bin not found\n"],
    ]) {
      const result = await bash.exec(`qpdf in.pdf ${flags}`);
      assert.deepEqual([result.exitCode, Buffer.from(result.stdoutBytes)], [status, Buffer.from(stdout)]);
      assert.ok(result.stderr.includes("WARNING: in.pdf: file is damaged\n"));
      assert.ok(result.stderr.includes("Attempting to reconstruct cross-reference table\n"));
      assert.ok(result.stderr.endsWith(diagnostic));
      const quiet = await bash.exec(`qpdf in.pdf ${flags} --warning-exit-0`);
      assert.deepEqual([quiet.exitCode, quiet.stderr, quiet.stdoutBytes],
        [status === 3 ? 0 : status, result.stderr, result.stdoutBytes]);
    }
    assert.deepEqual(await readFuseFile(bash.fs, "/in.pdf"), new Uint8Array(bytes));
  } finally {await bash.dispose();}
});

test("qpdf attachment object-read errors remain errors", async () => {
  // Alpha has no duplicate fallback here. An unterminated literal makes its
  // required stream object unreadable while leaving its xref entry intact.
  const bytes = Buffer.from(cases.sorted.pdf, "base64");
  const header = "4 0 obj\n";
  const offset = bytes.indexOf(`${header}<<`);
  assert.notEqual(offset, -1);
  bytes[offset + header.length] = "(".charCodeAt(0);
  const bash = await createRustWasmBash({forceNative: true, cwd: "/", files: {"/in.pdf": bytes}});
  try {
    for (const flags of ["--list-attachments", "--show-attachment=alpha", "--show-attachment=actual.bin"]) {
      const result = await bash.exec(`qpdf in.pdf ${flags}`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [2, "", "qpdf: in.pdf: invalid PDF object or stream\n"]);
    }
    assert.deepEqual(await readFuseFile(bash.fs, "/in.pdf"), new Uint8Array(bytes));
  } finally {await bash.dispose();}
});

// QPDF 12.4.2: add payload 00ff0a under key k, then remove k. Retain
// the exact native bytes so listing is tested independently of our writer.
for (const [name, stdout] of [["base", "in.pdf has no embedded files\n"], ["attached", "k -> 7,0\n"], ["emptied", ""]]) {
  test(`qpdf lists native ${name} attachment tree`, async () => {
    const bytes = readFileSync(new URL(`../tests/fixtures/qpdf-attachment-${name}.pdf`, import.meta.url));
    const bash = await createRustWasmBash({forceNative: true, cwd: "/", files: {"/in.pdf": bytes}});
    try {
      const listing = await bash.exec("qpdf in.pdf --list-attachments");
      assert.deepEqual([listing.exitCode, listing.stdout, listing.stderr], [0, stdout, ""]);
      const shown = await bash.exec("qpdf in.pdf --show-attachment=k");
      assert.deepEqual([shown.exitCode, Buffer.from(shown.stdoutBytes), shown.stderr], name === "attached"
        ? [0, Buffer.from([0, 255, 10]), ""]
        : [2, Buffer.alloc(0), "qpdf: attachment k not found\n"]);
      assert.deepEqual(await readFuseFile(bash.fs, "/in.pdf"), new Uint8Array(bytes));
    } finally {await bash.dispose();}
  });
}

// Recorded QPDF 11.9.0 output; no reference executable is needed at test time.
test("qpdf verbose attachment metadata and binary exports match recorded QPDF", async () => {
  const fixture = name => readFileSync(new URL(`../tests/fixtures/qpdf-attachment-${name}`, import.meta.url));
  const bytes = fixture("details.pdf");
  const bash = await createRustWasmBash({forceNative: true, cwd: "/", files: {"/in.pdf": bytes}});
  try {
    for (const [flags, expected] of [
      ["--list-attachments", Buffer.from("bare -> 40,0\nrich -> 42,0\n")],
      ["--list-attachments --verbose", fixture("details.txt")],
      ["--show-attachment=bare", fixture("bare.bin")],
      ["--show-attachment=rich", fixture("rich.bin")],
    ]) {
      const result = await bash.exec(`qpdf in.pdf ${flags}`);
      assert.deepEqual([result.exitCode, result.stderr, Buffer.from(result.stdoutBytes)], [0, "", expected], flags);
      assert.deepEqual(await readFuseFile(bash.fs, "/in.pdf"), new Uint8Array(bytes));
    }
    const script = "qpdf in.pdf --list-attachments --verbose";
    const expected = fixture("details.txt");
    const exact = await bash.exec(script, {limits: {maxOutputBytes: expected.length}});
    assert.deepEqual([exact.exitCode, exact.stderr, Buffer.from(exact.stdoutBytes)], [0, "", expected]);
    await assert.rejects(bash.exec(script, {limits: {maxInputBytes: bytes.length - 1}}), {limit: "maxInputBytes"});
    const memory = await bash.exec(script, {limits: {maxMemoryBytes: 1}});
    assert.notEqual(memory.exitCode, 0);
    assert.equal(memory.stdout, "");
    assert.match(memory.stderr, /working-memory/);
    const reason = new Error("cancel attachment listing");
    await assert.rejects(bash.exec(script, {signal: AbortSignal.abort(reason)}), error => error === reason);
    const bounded = await bash.exec(script, {limits: {maxOutputBytes: expected.length - 1}});
    assert.deepEqual([bounded.exitCode, bounded.stdout, bounded.stderr], [2, "", "qpdf: output byte limit exceeded\n"]);
    assert.deepEqual(await readFuseFile(bash.fs, "/in.pdf"), new Uint8Array(bytes));
  } finally {await bash.dispose();}
});

test("qpdf verbose listing does not decode unselected attachment payloads", async () => {
  const bytes = readFileSync(new URL("../tests/fixtures/qpdf-attachment-details.pdf", import.meta.url));
  const start = bytes.indexOf("42 0 obj");
  const filter = bytes.indexOf("FlateDecode", start);
  assert.ok(start >= 0 && filter > start);
  bytes.write("BogusDecode", filter);
  const bash = await createRustWasmBash({forceNative: true, cwd: "/", files: {"/in.pdf": bytes}});
  try {
    for (const [flags, fixture] of [["--verbose --list-attachments", "details.txt"], ["--show-attachment=bare", "bare.bin"]]) {
      const result = await bash.exec(`qpdf in.pdf ${flags}`);
      assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
      assert.deepEqual(Buffer.from(result.stdoutBytes), readFileSync(new URL(`../tests/fixtures/qpdf-attachment-${fixture}`, import.meta.url)));
    }
    assert.deepEqual(await readFuseFile(bash.fs, "/in.pdf"), new Uint8Array(bytes));
  } finally {await bash.dispose();}
});
