import assert from "node:assert/strict";
import { test } from "node:test";
import { evalSyncSplit } from "./index.js";
import { parseArguments, settings } from "./options.js";
import { chunks, files, run } from "./test-helpers.js";

// GNU split's uintmax_t chunk counts include values beyond Number.MAX_SAFE_INTEGER.
for (const count of ["9007199254740991", "9007199254740992", "9007199254740993", "18446744073709551615"]) {
  for (const mode of ["", "l/", "r/"]) {
    test(`-n ${mode}${count} elides empty chunks with bounded work`, async () => {
      const input = Buffer.from("a\nb");
      const args = ["-d", "-e", "-n", mode + count];
      const prefix = "x" + "0".repeat(count.length - 1);
      const expected = mode
        ? { [prefix + "0"]: "610a", [prefix + "1"]: "62" }
        : { [prefix + "0"]: "61", [prefix + "1"]: "0a", [prefix + "2"]: "62" };
      const result = await run(args, chunks(input, 1, true), { limits: { maxFiles: 3, maxSteps: 100, maxBufferBytes: 3 } });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.deepEqual(await files(result.fs), expected);
      const written: Record<string, string> = {};
      assert.equal(evalSyncSplit(input, args, undefined, (name, bytes) => {
        written[name] = Buffer.from(bytes).toString("hex");
        return true;
      }), "");
      assert.deepEqual(written, expected);
    });

    test(`-n ${mode}K/${count} extracts selected chunks without files`, async () => {
      for (const [selected, expected] of [["1", mode ? "a\n" : "a"], ["2", mode === "r/" ? "b" : mode === "l/" ? "" : "\n"], [count, ""]]) {
        const args = ["-n", `${mode}${selected}/${count}`];
        const result = await run(args, "a\nb", { limits: { maxFiles: 1, maxSteps: 100 } });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, expected);
        assert.equal(result.stderr, "");
        assert.deepEqual(await files(result.fs), {});
        assert.equal(evalSyncSplit(Buffer.from("a\nb"), args), expected);
      }
    });
  }
}

test("chunk count and selection retain every digit", () => {
  const args = parseArguments(["-n9007199254740993/18446744073709551615"], settings({}));
  assert.ok("size" in args);
  assert.equal(args.size, 18446744073709551615n);
  assert.equal(args.selectedChunk, 9007199254740993n);
});

test("large chunk counts retain admission limits before reading or writing", async () => {
  for (const [args, limits, diagnostic] of [
    [["-n9007199254740993"], { maxFiles: 3 }, "file limit"],
    [["-d", "-e", "-n9007199254740993"], { maxSuffixLength: 15 }, "suffix length limit"],
    [["-n9007199254740993/9007199254740992"], {}, "invalid chunk number"],
  ] as const) {
    let read = false;
    const input = (async function* () { read = true; yield Buffer.from("abc"); })();
    const result = await run(args, input, { limits });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
    assert.equal(read, false);
    assert.deepEqual(await files(result.fs), {});
  }
});

test("large elided chunks still enforce actual output and work limits", async () => {
  for (const mode of ["", "l/", "r/"]) {
    for (const [limit, diagnostic] of [["maxFiles", "file"], ["maxInputBytes", "input"], ["maxOutputBytes", "output"], ["maxSteps", "work"]] as const) {
      const result = await run(["-e", "-n", mode + "9007199254740993"], "a\nb", { limits: { [limit]: 1 } });
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes(`${diagnostic} limit`), result.stderr);
    }
  }
});

test("large elided counts create no files for empty input", async () => {
  for (const mode of ["", "l/", "r/"]) {
    const args = ["-e", "-n", mode + "18446744073709551615"];
    const result = await run(args, "", { limits: { maxFiles: 1, maxSteps: 1 } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(await files(result.fs), {});
    assert.equal(evalSyncSplit(new Uint8Array(), args, undefined, () => {
      assert.fail("empty input must not create a file");
    }), "");
  }
});

test("suffix capacity remains exact above the safe integer range", async () => {
  const count = 26n ** 12n;
  for (const [size, width] of [[count, 12], [count + 1n, 13]] as const) {
    const result = await run(["-e", "-n", String(size)], "a");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await files(result.fs), { ["x" + "a".repeat(width)]: "61" });
  }
});
