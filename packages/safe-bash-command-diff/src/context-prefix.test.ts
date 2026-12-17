import assert from "node:assert/strict";
import test from "node:test";
import { IndexedDocument } from "safe-bash-diff-engine/document";
import { Budget, type DiffPatchOptions } from "safe-bash-diff-engine/shared";
import { filesystem, run } from "./helpers.test-support.js";

for (const format of [[], ["-u"], ["-c"]]) {
  for (const report of [[], ["-s"]]) {
    for (const text of ["", "same", "same\r\n", "\ufeffsame\n", "binary\0\n", "same\n".repeat(3300), new Uint8Array([255, 10])]) {
      test(`raw equality skips line comparisons: ${[...format, ...report]}, ${text.length} bytes`, async t => {
        t.mock.method(IndexedDocument.prototype, "equal", async () => assert.fail("per-line comparison"));
        const result = await run("diff", [...format, ...report, "-L", "old", "-L", "new", "left", "right"], {
          files: { left: text, right: text },
        });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, report.length ? "Files old and new are identical\n" : "");
        assert.equal(result.stderr, "");
      });
    }
  }
}

for (const format of ["-u", "-c"]) {
  test(`late ${format} edits skip complete prefix lines across byte blocks`, async t => {
    const equal = IndexedDocument.prototype.equal;
    const compare = t.mock.method(IndexedDocument.prototype, "equal", equal);
    const prefix = "same\n".repeat(3300);
    const result = await run("diff", [format, "-L", "old", "-L", "new", "left", "right"], {
      files: { left: prefix + "before\n", right: prefix + "after!\n" },
    });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(compare.mock.calls.every(call => call.arguments[0] >= 3300), "matching prefix was compared line by line");
    assert.equal(result.stdout, format === "-u"
      ? "--- old\n+++ new\n@@ -3298,4 +3298,4 @@\n same\n same\n same\n-before\n+after!\n"
      : "*** old\n--- new\n***************\n*** 3298,3301 ****\n  same\n  same\n  same\n! before\n--- 3298,3301 ----\n  same\n  same\n  same\n! after!\n");
  });

  test(`${format} prefix scan preserves bytes, normalization and ignored changes`, async () => {
    for (const [left, right, flags] of [
      ["x".repeat(16383) + "\nold\n", "x".repeat(16383) + "\nnew\n", []],
      ["x".repeat(16384) + "old\n", "x".repeat(16384) + "new\n", []],
      ["same\r\n".repeat(2750) + "A\r\nx\n", "same\r\n".repeat(2750) + "a\r\ny\n", ["-i"]],
      ["same\r\n".repeat(2750) + "A\r\nx\n", "same\r\n".repeat(2750) + "a\r\ny\n", ["--strip-trailing-cr"]],
      ["same\n a\nx\n", "same\na \ny\n", ["-w"]],
      ["same\n \nx\n", "same\n\t\ny\n", ["-b", "-B"]],
      ["same\nold\n", "same\nnew\n", ["-I", "old\\|new", "-s"]],
      ["same\nold", "same\nnew", []],
      ["same\nold\n", "same\nnew", []],
      ["same\0old", "same\0new", []],
      ["same\0old", "same\0new", ["-a"]],
      [new Uint8Array([255, 10, 97]), new Uint8Array([255, 10, 98]), []],
      ["function()\nsame\nold\n", "function()\nsame\nnew\n", ["-F", "^function"]],
    ] as const) {
      const fs = await filesystem({ left, right });
      const args = [format, ...flags, "left", "right"];
      const outputs: Buffer[] = [];
      const results = [];
      for (const maxWork of [Infinity, 10000000]) {
        const chunks: Uint8Array[] = [];
        const result = await run("diff", args, { fs, options: { maxWork }, stdout: { async write(bytes) { chunks.push(bytes.slice()); } } });
        results.push([result.exitCode, result.stderr]);
        outputs.push(Buffer.concat(chunks));
      }
      assert.deepEqual(results[0], results[1], String(flags));
      assert.deepEqual(outputs[0], outputs[1], String(flags));
    }
  });
}

for (const format of [[], ["-u"], ["-c"]]) {
  test(`${format} reportSame preserves limits and diagnostics`, async () => {
    for (const options of [
      { maxWork: 10 }, { maxInputBytes: 2 }, { maxOutputBytes: 2 }, { maxLines: 1 },
      { maxMatrixCells: 1 }, { maxHunks: 1 },
    ] satisfies DiffPatchOptions[]) {
      const args = [...format, "-s", "left", "right"];
      const result = await run("diff", args, { files: { left: "same\n", right: "same\n" }, options });
      assert.equal(result.exitCode, options.maxWork || options.maxInputBytes || options.maxOutputBytes ? 2 : 0, JSON.stringify(options));
      if (result.exitCode === 2) assert.match(result.stderr, /limit exceeded/u);
      else assert.equal(result.stdout, "Files left and right are identical\n");
    }
    for (const options of [{ maxLines: 1 }, { maxMatrixCells: 1 }, { maxHunks: 1 }]) {
      const result = await run("diff", [...format, "left", "right"], {
        files: { left: "same\na\nsame\nsame\nsame\nsame\nsame\nsame\nsame\nb\n", right: "same\nx\nsame\nsame\nsame\nsame\nsame\nsame\nsame\ny\n" }, options,
      });
      assert.equal(result.exitCode, 2);
      assert.match(result.stderr, /limit exceeded/u);
    }
  });

  test(`${format} finite work still compares identical lines`, async t => {
    const compare = t.mock.method(IndexedDocument.prototype, "equal");
    const result = await run("diff", [...format, "-s", "left", "right"], {
      files: { left: "same\n", right: "same\n" }, options: { maxWork: 1000 },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(compare.mock.calls.length > 0);
  });

  test(`${format} raw equality retains cancellation after loading`, async t => {
    const checkpoint = Budget.prototype.checkpoint, load = IndexedDocument.prototype.load;
    const controller = new AbortController(), reason = new Error("cancel raw comparison");
    let loaded = 0;
    t.mock.method(IndexedDocument.prototype, "load", async function (this: IndexedDocument, ...args: Parameters<typeof load>) {
      await load.apply(this, args); loaded++;
    });
    t.mock.method(Budget.prototype, "checkpoint", function (this: Budget) {
      if (loaded === 2) controller.abort(reason);
      return checkpoint.call(this);
    });
    await assert.rejects(run("diff", [...format, "-s", "left", "right"], {
      files: { left: "same\n", right: "same\n" }, signal: controller.signal,
    }), error => error === reason);
  });
}
