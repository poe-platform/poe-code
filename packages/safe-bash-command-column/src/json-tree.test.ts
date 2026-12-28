import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createColumnCommand, type ColumnCommandsOptions } from "./index.js";

const tree = ["-J", "-N", "ID,PARENT,NAME", "-i1", "-p2", "-r3"];
async function run(input: string, args = tree, options: ColumnCommandsOptions = {}, overrides: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await createColumnCommand(options).execute({
    command: "column", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource(input),
    stdout: { async write(bytes) { assert.ok(bytes.length <= 8192); stdout += Buffer.from(bytes).toString(); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } }, ...overrides,
  });
  return { ...result, stdout, stderr };
}

// Recorded with util-linux 2.39.3; ASCII tree control uses LC_ALL=C.
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/json-trees.json", import.meta.url), "utf8")) as {
  name: string; args: string[]; input: string; stdout: string;
}[];
for (const fixture of fixtures) {
  test(`JSON tree reference: ${fixture.name}`, async () => {
    assert.deepEqual(await run(fixture.input, fixture.args), { exitCode: 0, stdout: fixture.stdout, stderr: "" });
  });
}

for (const selector of ["--tree", "--tree-id", "--tree-parent"]) {
  for (const value of ["missing", "1,2"]) {
    test(`JSON tree validates ${selector} ${value} before output`, async () => {
      const result = await run("1 0 root\n", [...tree, selector, value]);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /undefined column name|tree options require a single column/);
    });
  }
}

test("JSON tree preserves typed cells, selected key order and raw large numbers", async () => {
  const result = await run("1:0:9007199254740993:yes:42\n2:1::No:\n", [
    "-J", "-s:", "-i1", "-p2", "-r3", "-H1,2", "-O5,4,3", "-nREPORT",
    "-Cname=ID", "-Cname=PARENT", "-Cname=VALUE,json=number",
    "-Cname=ENABLED,json=boolean", "-Cname=ITEMS,json=array-number",
  ]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /"value": 9007199254740993,/);
  const parsed = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(parsed.report[0]), ["items", "enabled", "value", "children"]);
  assert.deepEqual(parsed.report[0].items, ["42"]);
  assert.equal(parsed.report[0].enabled, true);
  assert.deepEqual(parsed.report[0].children, [{ items: [null], enabled: false, value: null }]);
});

test("JSON tree keeps sibling order, roots, cycles and duplicate IDs without losing rows", async () => {
  const result = await run("2 1 child\n3 1 sibling\n1 2 root\n1 0 duplicate\n4 9 orphan\n", [...tree, "-H1,2"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { table: [
    { name: "child", children: [{ name: "root", children: [{ name: "sibling" }] }] },
    { name: "duplicate" }, { name: "orphan" },
  ] });
});

test("JSON tree accounts for relationship metadata", async () => {
  const input = "1 0 A\n2 1 B\n";
  const options = { limits: { maxRetainedBytes: 700 } };
  assert.equal((await run(input, ["-J", "-N", "ID,PARENT,NAME"], options)).exitCode, 0);
  assert.match((await run(input, tree, options)).stderr, /retention limit/);
});

test("JSON tree bounds indentation output and work on deep input", async () => {
  const input = Array.from({ length: 4000 }, (_, index) => `${index + 1} ${index} x\n`).join("");
  for (const [limits, diagnostic] of [
    [{ maxOutputBytes: 100_000 }, /output(?: padding)? limit/],
    [{ maxSteps: 500_000 }, /work limit/],
  ] as const) {
    const result = await run(input, tree, { limits });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, diagnostic);
    if ("maxOutputBytes" in limits) assert.ok(Buffer.byteLength(result.stdout) <= limits.maxOutputBytes);
  }
});

test("JSON tree awaits bounded writes and stops on cancellation inside children", async () => {
  const controller = new AbortController(), reason = new Error("JSON tree cancelled");
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  let output = "", writes = 0;
  const pending = run("1 0 root\n2 1 child\n", tree, {}, { signal: controller.signal, stdout: { async write(bytes) {
    writes++;
    output += Buffer.from(bytes).toString();
    if (output.includes('"children"')) { entered(); await gate; }
  } } });
  // A flat implementation completes without entering the children write.
  await Promise.race([ready, pending.then(() => assert.fail("children were not emitted"))]);
  const before = writes;
  const rejection = assert.rejects(pending, error => error === reason);
  controller.abort(reason);
  await rejection;
  release();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(writes, before);
});
