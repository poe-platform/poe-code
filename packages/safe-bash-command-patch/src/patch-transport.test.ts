import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { Budget } from "safe-bash-diff-engine/shared";
import { StoredPatchInput } from "./stored-input.js";
import { contents, run, storageBudget } from "./helpers.test.js";

const timestamp = "\t2024-01-01 00:00:00 +0000";
const unified = `--- target${timestamp}\n+++ target${timestamp}\n@@ -1,3 +1,3 @@\n keep\n-old\n+new\n tail\n`;
const context = `*** target${timestamp}\n--- target${timestamp}\n***************\n*** 1,3 ****\n  keep\n- old\n  tail\n--- 1,3 ----\n  keep\n+ new\n  tail\n`;

function wrap(text: string, indent: string, nesting: number): string {
  return text.slice(0, -1).split("\n").map(line => indent + (line.startsWith("-") ? "- ".repeat(nesting) : "") + line + "\n").join("");
}

// Recorded GNU patch 2.7.6: patch --batch --quiet exits 0, emits no output,
// replaces old with new, and leaves only target. RFC 934 headers include dates.
for (const [name, input] of [
  ["plain", unified],
  ["spaces", wrap(unified, "    ", 0)],
  ["tabs", wrap(unified, "\t", 0)],
  ["mixed indentation", wrap(unified, " \t", 0)],
  ["RFC 934", wrap(context, "", 1)],
  ["nested RFC 934", wrap(context, "", 2)],
  ["indented RFC 934", wrap(context, "    ", 2)],
  ["indented normal", wrap("1c1\n< old\n---\n> new\n", "    ", 0)],
  ["indented ed", wrap("1c\nnew\n.\n", "\t", 0)],
] as const) test(`patch unwraps ${name}`, async () => {
  const single = name.endsWith("normal") || name.endsWith("ed");
  const result = await run("patch", ["--batch", "--quiet", "target"], {
    files: { target: single ? "old\n" : "keep\nold\ntail\n" }, input,
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(await contents(result.fs, "target"), single ? "new\n" : "keep\nnew\ntail\n");
  assert.deepEqual((await readFuseDirectory(result.fs, "/work")).map(entry => new TextDecoder().decode(entry.name)), ["target"]);
});

test("indented mail and CRLF preserve payload indentation and incomplete lines", async () => {
  const input = "From: sender\nSubject: change\n\n" + wrap(
    "--- target\n+++ target\n@@ -1 +1 @@\n-  old\n\\ No newline at end of file\n+  new\n\\ No newline at end of file\n", "\t", 0) + "-- \nsignature\n";
  const result = await run("patch", ["--quiet"], { files: { target: "  old" }, input: input.replaceAll("\n", "\r\n") });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await contents(result.fs, "target"), "  new");
});

test("wrapped bodies remain streamed with bounded reads and storage", async t => {
  storageBudget(t, 2);
  t.mock.method(Budget.prototype, "read", () => assert.fail("whole patch read"));
  t.mock.method(Budget.prototype, "split", () => assert.fail("whole patch split"));
  const read = StoredPatchInput.prototype.read;
  t.mock.method(StoredPatchInput.prototype, "read", async function(this: StoredPatchInput, index: number, prefix?: number) {
    if (index >= 0 && index < this.length) {
      const line = await this.document.line(this.start + index);
      if (line.end - line.start > 16384) assert.ok(prefix !== undefined && prefix <= 128);
    }
    return read.call(this, index, prefix);
  });
  const old = "  " + "a".repeat(32768), replacement = "  " + "b".repeat(32768);
  const input = wrap(`--- target${timestamp}\n+++ target${timestamp}\n@@ -1 +1 @@\n-${old}\n+${replacement}\n`, "    ", 2);
  const result = await run("patch", ["--quiet"], { files: { target: old + "\n" }, input });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await contents(result.fs, "target"), replacement + "\n");
});

test("unwrapping still enforces patch line limits without changing files", async () => {
  const result = await run("patch", ["--quiet"], {
    files: { target: "keep\nold\ntail\n" }, input: wrap(unified, "    ", 0), options: { maxLines: 3 },
  });
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /limit/u);
  assert.equal(await contents(result.fs, "target"), "keep\nold\ntail\n");
});

test("transport prefixes crossing storage blocks preserve literal dash-space payloads", async () => {
  const input = wrap(`--- target${timestamp}\n+++ target${timestamp}\n@@ -1 +1 @@\n-- old\n+- new\n`, " ".repeat(16383), 2);
  const result = await run("patch", ["--quiet"], { files: { target: "- old\n" }, input });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await contents(result.fs, "target"), "- new\n");
});

test("wrapped patch rejects contain logical patch lines", async () => {
  const result = await run("patch", ["--force"], {
    files: { target: "different\n" }, input: wrap(`--- target${timestamp}\n+++ target${timestamp}\n@@ -1 +1 @@\n-old\n+new\n`, "    ", 2),
  });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "patching file target\nHunk #1 FAILED at 1.\n1 out of 1 hunk FAILED -- saving rejects to file target.rej\n");
  assert.equal(result.stderr, "");
  assert.equal(await contents(result.fs, "target"), "different\n");
  assert.equal(await contents(result.fs, "target.rej"), `--- target${timestamp}\n+++ target${timestamp}\n@@ -1 +1 @@\n-old\n+new\n`);
});

test("wrapped headers still reject paths outside the supplied filesystem", async () => {
  const result = await run("patch", ["--quiet", "-p0"], {
    files: { target: "old\n" }, input: wrap("--- ../target\n+++ ../target\n@@ -1 +1 @@\n-old\n+new\n", "    ", 1),
  });
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /path|escape/u);
  assert.equal(await contents(result.fs, "target"), "old\n");
});
