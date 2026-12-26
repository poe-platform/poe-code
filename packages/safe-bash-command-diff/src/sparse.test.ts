import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { IndexedDocument } from "safe-bash-diff-engine/document";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { filesystem, run } from "./helpers.test-support.js";
import { storageBudget } from "./storage.test-support.js";
import { Budget } from "safe-bash-diff-engine/shared";
import { toByteSource } from "safe-bash-contracts";
import { createDiffCommand } from "./index.js";

// Recorded GNU diff 3.10 output; the unchanged blanks are outside hunk context.
const sparseHashes = {
  1000: "9e3b3c5732e178a21f9b2f485bfa07445dc2dfa24dd76b0d98d4870d02326658",
  2000: "588b2028ce1f6e33c42309b2fbb4d6f1d02f9356a4aa90e25d425be831ddb80b",
  4000: "42a10f6ed7516c12686d6103968a1d3872e59256e7e99a620360e0c4a04b9d79",
};
for (const size of [1000, 2000, 4000] as const) for (const blanks of [false, true]) {
  test(`sparse replacements use linear comparisons and storage: ${size}, blanks=${blanks}`, async t => {
    const lines = Array.from({ length: size }, (_, i) => blanks && (i === 100 || i === 101) ? "" : `line ${i}`);
    const before = lines.join("\n") + "\n";
    const after = lines.map((line, i) => `${line}${i % 100 === 50 ? " changed" : ""}\n`).join("");
    let comparisons = 0, allocated = 0, largest = 0;
    const equal = IndexedDocument.prototype.equal, allocate = PagedStorage.prototype.allocate;
    t.mock.method(IndexedDocument.prototype, "equal", function (this: IndexedDocument, ...args: Parameters<typeof equal>) {
      comparisons++;
      return equal.apply(this, args);
    });
    t.mock.method(PagedStorage.prototype, "allocate", function (this: PagedStorage, bytes: number) {
      allocated += bytes;
      largest = Math.max(largest, bytes);
      return allocate.call(this, bytes);
    });
    const result = await run("diff", ["-u", "--label=a", "--label=b", "before", "after"], { files: { before, after } });
    t.after(() => result.fs.destroy());
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(result.stderr, "");
    // Recorded GNU diff output, with no reference subprocess in the test suite.
    const expected = readFileSync(new URL("./fixtures/sparse-unified.diff", import.meta.url), "utf8");
    if (size === 1000) assert.equal(result.stdout, expected);
    assert.equal(createHash("sha256").update(result.stdout).digest("hex"), sparseHashes[size]);
    assert.ok(comparisons < size * 4, `${comparisons} line comparisons`);
    assert.ok(largest < size * 32, `${largest} largest allocation`);
    assert.ok(allocated < size * 256, `${allocated} allocated bytes`);
  });
}

test("ordered matches and ambiguous ties preserve the original minimal edit script", async () => {
  const lines = Array.from({ length: 16 }, (_, i) => `${i}\n`);
  for (const middle of [
    lines, // Unique ordered matches, with insertions and deletions on both ends.
    [...lines.slice(0, 5), "inserted\n", ...lines.slice(7)],
    [...lines.slice(1), lines[0]!], // Unique but reordered: multiple minimal scripts.
    [...lines, lines[0]!], // Repeated only on the new side.
    [...lines].reverse(),
    Array.from({ length: 16 }, (_, i) => `${i % 3}\n`),
  ]) {
    for (const repeatedOld of [false, true]) {
      const old = "old\n" + (repeatedOld ? [...lines, lines[0]!] : lines).join("") + "old-end\n";
      const next = "new\n" + middle.join("") + "new-end\n";
      for (const flags of [["-u"], ["-n"], ["-i", "-w", "-u"]]) {
        const args = [...flags, "-I", "^NEVER$", "old", "new"];
        const files = { old, new: next };
        const expected = await run("diff", args, { files, buffered: true });
        const actual = await run("diff", args, { files });
        assert.equal(actual.exitCode, 1, actual.stderr);
        assert.equal(actual.stdout, expected.stdout);
        assert.equal(actual.stderr, expected.stderr);
      }
    }
  }
});

test("hash candidates still require byte equality", async t => {
  const line = IndexedDocument.prototype.line;
  t.mock.method(IndexedDocument.prototype, "line", async function (this: IndexedDocument, position: number) {
    const value = await line.call(this, position);
    return { ...value, hash: position }; // Distinct hashes, equal between unequal inputs.
  });
  const old = Array.from({ length: 16 }, (_, i) => `a${i}\n`).join("");
  const next = Array.from({ length: 16 }, (_, i) => `b${i}\n`).join("");
  const actual = await run("diff", ["old", "new"], { files: { old, new: next } });
  assert.equal(actual.exitCode, 1, actual.stderr);
  assert.equal(actual.stdout, "1,16c1,16\n" + old.split("\n").slice(0, -1).map(line => `< ${line}\n`).join("")
    + "---\n" + next.split("\n").slice(0, -1).map(line => `> ${line}\n`).join(""));
});

for (const collision of [false, true]) {
  test(`repeated runs preserve minimal edits and ties: collision=${collision}`, async t => {
    if (collision) {
      const line = IndexedDocument.prototype.line;
      t.mock.method(IndexedDocument.prototype, "line", async function (this: IndexedDocument, position: number) {
        const value = await line.call(this, position);
        const bytes = await this.data.read(8 + value.start, value.end - value.start);
        const text = new TextDecoder().decode(bytes);
        // Collide different payloads within an otherwise ordered run.
        return { ...value, hash: ["line 4\n", "\n", "line 7\n", "replacement\n"].includes(text) ? 123 : value.hash };
      });
    }
    const lines = Array.from({ length: 20 }, (_, i) => i === 5 || i === 6 ? "" : `line ${i}`);
    const repeated = [...lines.slice(0, 12), "repeat", "repeat", "repeat", ...lines.slice(12)];
    for (const middle of [
      repeated,
      ["inserted", ...repeated], // Shifted, complete runs.
      repeated.filter((_, i) => i !== 5), // Shortened run.
      [...repeated.slice(0, 5), "", ...repeated.slice(5)], // Lengthened run.
      [...repeated.slice(0, 6), "split", ...repeated.slice(6)],
      [...repeated.slice(0, 5), "replacement", ...repeated.slice(6)],
      [...repeated.slice(0, 6), ...repeated.slice(7), ""], // Separated repetitions.
      [...repeated.slice(7), ...repeated.slice(0, 7)], // Reordered runs.
      [...repeated.slice(0, 5), ...repeated.slice(7)], // Deleted run.
      [...repeated.slice(0, 6)], // Partial run at the end.
    ]) {
      for (const reverse of [false, true]) for (const flags of [["-u"], ["-n"], ["-i", "-w", "-u"]]) {
        const old = "old\n" + repeated.join("\n") + "\nold-end\n";
        const next = "new\n" + middle.join("\n") + "\nnew-end\n";
        const files = reverse ? { old: next, new: old } : { old, new: next };
        const args = [...flags, "-I", "^NEVER$", "old", "new"];
        const expected = await run("diff", args, { files, buffered: true });
        const actual = await run("diff", args, { files });
        try {
          assert.equal(actual.exitCode, expected.exitCode);
          assert.equal(actual.stdout, expected.stdout);
          assert.equal(actual.stderr, expected.stderr);
        } finally { await actual.fs.destroy(); await expected.fs.destroy(); }
      }
    }
  });
}

for (const blanks of [false, true]) for (const outcome of ["success", "work", "matrix", "write", "cancel"] as const) {
  test(`sparse alignment keeps limits and releases spilled storage: ${outcome}, blanks=${blanks}`, async t => {
    storageBudget(t, 1);
    const lines = Array.from({ length: 1000 }, (_, i) => blanks && (i === 100 || i === 101) ? "" : `line ${i}`);
    const old = lines.join("\n") + "\n";
    const next = lines.map((line, i) => `${line}${i % 100 === 50 ? " changed" : ""}\n`).join("");
    const controller = new AbortController(), reason = new Error("sparse alignment cancelled");
    const write = PagedStorage.prototype.write;
    let indexed = false;
    t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
      if (bytes.length === 8) {
        indexed = true;
        if (outcome === "write") throw new Error("sparse index write failed");
        if (outcome === "cancel") controller.abort(reason);
      }
      return write.call(this, position, bytes);
    });
    const step = Budget.prototype.step;
    t.mock.method(Budget.prototype, "step", function (this: Budget, amount?: number) {
      return step.call(this, indexed && outcome === "work" ? 1000001 : amount);
    });
    const pending = run("diff", ["-u", "old", "new"], { files: { old, new: next }, signal: controller.signal,
      options: { maxWork: 1000000, maxMatrixCells: outcome === "matrix" ? 1000 : 902 * 902 } });
    if (outcome === "cancel") await assert.rejects(pending, error => error === reason);
    else {
      const result = await pending;
      assert.equal(result.exitCode, outcome === "success" ? 1 : 2, result.stderr);
      if (outcome !== "success") {
        assert.equal(result.stdout, "");
        assert.match(result.stderr, outcome === "write" ? /internal error/ : /limit exceeded/);
      }
    }
  });
}

for (const blanks of [false, true]) for (const denied of [false, true]) {
  test(`sparse index admits and releases caller memory: denied=${denied}, blanks=${blanks}`, async t => {
    storageBudget(t, 1);
    const size = 1000;
    const lines = Array.from({ length: size }, (_, i) => blanks && (i === 100 || i === 101) ? "" : `line ${i}`);
    const old = lines.join("\n") + "\n";
    const next = lines.map((line, i) => `${line}${i % 100 === 50 ? " changed" : ""}\n`).join("");
    const fs = await filesystem({ old, new: next });
    t.after(() => fs.destroy());
    let live = 0, peak = 0, indexing = false, admissions = 0;
    const allocate = PagedStorage.prototype.allocate;
    t.mock.method(PagedStorage.prototype, "allocate", function (this: PagedStorage, bytes: number) {
      if (bytes === (2 * 901 + 1) * 8 + 901 * 4) indexing = true;
      return allocate.call(this, bytes);
    });
    const result = await createDiffCommand().execute({
      command: "diff", args: ["-u", "old", "new"], fs, cwd: "/work", env: {},
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write() {} },
      memoryBudget: { reserve(bytes) {
        if (indexing) {
          admissions++;
          if (denied) throw new Error("index memory denied");
        }
        live += bytes; peak = Math.max(peak, live);
        assert.ok(live <= 256 * 1024, `resident memory: ${live}`);
        return () => { live -= bytes; };
      } },
    });
    assert.equal(result.exitCode, denied ? 2 : 1);
    assert.ok(admissions > 0);
    assert.ok(peak > 0);
    assert.equal(live, 0);
  });
}
