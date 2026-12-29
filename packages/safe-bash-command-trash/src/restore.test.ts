import assert from "node:assert/strict";
import test from "node:test";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createTrashCommand, type TrashLimits } from "./index.js";

// Recorded contract: trash-cli's trash-restore(1), run_restore_action.py and
// restore_asking_the_user.py: cwd subtree, ascending date/path, comma/range indexes.
async function run(args: string[], input: string | CommandContext["stdin"] = "", limits?: Partial<TrashLimits>, signal = new AbortController().signal) {
  const restored: string[] = [];
  let stdout = "", stderr = "";
  const result = await createTrashCommand({ ...(limits ? { limits } : {}), backend: {
    async put() { assert.fail("unexpected put"); },
    async list() { return [
      { item: "b", path: "/work/b", deletionDate: "2026-12-02" },
      { item: "a", path: "/work/a", deletionDate: "2026-12-03" },
      { item: "c", path: "/work/sub/c", deletionDate: "2026-12-01" },
      { item: "outside", path: "/worker/file", deletionDate: "2026-11-01" },
    ]; },
    async restore(item) { restored.push(item); },
  } }, "trash-restore").execute({
    command: "trash-restore", args, cwd: "/work", env: {}, fs: {} as CommandContext["fs"],
    stdin: typeof input === "string" ? toByteSource(input) : input, signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr, restored };
}

test("restore lists cwd candidates in date order and accepts comma selections and ranges", async () => {
  assert.deepEqual(await run([], "0,1-2\n"), { exitCode: 0, stderr: "", restored: ["c", "b", "a"],
    stdout: "   0 2026-12-01 /work/sub/c\n   1 2026-12-02 /work/b\n   2 2026-12-03 /work/a\nWhat file to restore [0..2]: " });
});

for (const space of [" ", "\u00a0", "\u2003", "\u202f", "\u3000"]) {
  for (const [selection, restored] of [["0", ["c"]], ["0,2", ["c", "a"]], ["0-2", ["c", "b", "a"]]] as const) {
    for (const ending of ["\n", ""]) test(`restore accepts ${JSON.stringify(space)} around ${selection} at ${ending ? "newline" : "EOF"} across UTF-8 chunks`, async () => {
      const input = space + selection.replaceAll(",", `${space},${space}`).replaceAll("-", `${space}-${space}`) + space + ending;
      const expected = await run([], input);
      assert.equal(expected.exitCode, 0);
      assert.equal(expected.stderr, "");
      assert.deepEqual(expected.restored, restored);
      const bytes = new TextEncoder().encode(input);
      for (const width of [1, 2, 3, 7, bytes.length]) {
        async function* chunks() {
          for (let offset = 0; offset < bytes.length; offset += width) yield bytes.subarray(offset, offset + width);
        }
        assert.deepEqual(await run([], chunks()), expected, `chunk width ${width}`);
      }
    });
  }
}

test("restore flushes incomplete UTF-8 at newline and EOF before any mutation", async () => {
  for (const ending of [new Uint8Array(), new Uint8Array([10, 0xa0])]) {
    async function* input() {
      yield new TextEncoder().encode("0,1");
      yield new Uint8Array([0xc2]);
      yield ending;
    }
    const result = await run([], input());
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "trash-restore: Invalid entry: not an index\n");
    assert.deepEqual(result.restored, []);
  }
});

test("restore bounds selection bytes independently of UTF-8 chunking", async () => {
  for (const width of [1, 2, 3, 1000]) {
    const bytes = new TextEncoder().encode("\u3000".repeat(100) + "0\n");
    async function* input() {
      for (let offset = 0; offset < bytes.length; offset += width) yield bytes.subarray(offset, offset + width);
    }
    const result = await run([], input(), { maxOutputBytes: 200 });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "trash-restore: trash selection exceeds input limit\n");
    assert.deepEqual(result.restored, []);
  }
});

test("restore stops at the first newline and closes stdin", async () => {
  let closed = false;
  async function* input() {
    try {
      yield new TextEncoder().encode("0\ninvalid\n");
      assert.fail("unexpected input read");
    } finally { closed = true; }
  }
  assert.deepEqual((await run([], input())).restored, ["c"]);
  assert.equal(closed, true);
});

test("restore preserves cancellation while decoding fragmented input", async () => {
  const controller = new AbortController();
  const reason = new Error("cancelled");
  let closed = false;
  async function* input() {
    try {
      yield new Uint8Array([0xc2]);
      controller.abort(reason);
      yield new Uint8Array([0xa0, 0x30, 10]);
    } finally { closed = true; }
  }
  await assert.rejects(run([], input(), undefined, controller.signal), error => error === reason);
  assert.equal(closed, true);
});

test("restore filters normalized paths and supports all sort modes", async () => {
  assert.deepEqual((await run(["./sub/../sub/"], "0\n")).restored, ["c"]);
  assert.deepEqual((await run(["/work/a"], "0\n")).restored, ["a"]);
  assert.deepEqual((await run(["--sort=path"], "0-2\n")).restored, ["a", "b", "c"]);
  assert.deepEqual((await run(["--sort", "none"], "0-2\n")).restored, ["b", "a", "c"]);
});

test("restore preserves direct opaque IDs and refuses malformed selections before mutation", async () => {
  assert.deepEqual(await run(["id"]), { exitCode: 0, stdout: "", stderr: "", restored: ["id"] });
  for (const selection of ["0,3", "0,-1", "0,1-999999999", "0,no", "0,", "1e0"]) {
    const result = await run([], selection);
    assert.equal(result.exitCode, 1, selection);
    assert.deepEqual(result.restored, []);
  }
  for (const args of [["--sort=bad"], ["--overwrite"], ["a", "b"]]) {
    assert.equal((await run(args)).exitCode, 1);
  }
});

test("restore cancellation, empty listings and budgets never restore implicitly", async () => {
  assert.deepEqual((await run([], "\n")).restored, []);
  assert.deepEqual((await run([])).restored, []);
  const empty = await run(["/missing"]);
  assert.equal(empty.exitCode, 0);
  assert.ok(empty.stdout.includes("No files trashed"));
  for (const limits of [{ maxItems: 2 }, { maxOutputBytes: 20 }]) {
    const result = await run([], "0", limits);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.restored, []);
  }
});
