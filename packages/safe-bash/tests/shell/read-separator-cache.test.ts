import assert from "node:assert/strict";
import { test } from "node:test";
import { toByteSource } from "../../src/contracts/index.js";
import { shellValueFromBytes, shellValueText } from "../../src/contracts/value.js";
import { ShellInput } from "../../src/shell/input.js";
import { Budget, defaultLimits } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

for (const size of [1, 128, 1024]) {
  test(`read builds ${size} multibyte separators once across records`, async context => {
    const separators = Array.from({ length: size }, (_, index) => String.fromCodePoint(0x4e00 + index)).join("");
    const { shell } = setup({ env: { SEPARATORS: separators, LC_ALL: "C.UTF-8" } });
    context.after(() => shell.dispose());
    const add = Set.prototype.add;
    let insertions = 0;
    const mock = context.mock.method(Set.prototype, "add", function (this: Set<unknown>, value: unknown) {
      if (typeof value === "number" && value >= 16777216 && value < 34000000) insertions++;
      return add.call(this, value);
    });
    const count = 16;
    const result = await shell.exec('IFS=$SEPARATORS; for ((i=0;i<16;i++)); do read -r first last || exit 1; args "$first" "$last"; done', {
      stdin: Array.from({ length: count }, (_, index) => `row${index}一value${index}\n`).join(""),
    });
    mock.mock.restore();
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, Array.from({ length: count }, (_, index) => JSON.stringify([`row${index}`, `value${index}`])).join(""));
    assert.equal(insertions, size, "separator construction must be independent of record count");
  });
}

test("read replaces cached separators when IFS or locale changes", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    IFS=é; LC_ALL=C.UTF-8; read -r -a values; args "\${values[@]}";
    LC_ALL=C; read -r -a values; args "\${values[@]}";
    LC_ALL=C.UTF-8; read -r -a values; args "\${values[@]}";
    IFS=一; read -r -a values; args "\${values[@]}";
    IFS=é; read -r -a values; args "\${values[@]}";
  `, { stdin: "aéb\n".repeat(3) + "a一béb\n".repeat(2) });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, [["a", "b"], ["a", "", "b"], ["a", "b"], ["a", "béb"], ["a一b", "b"]].map(values => JSON.stringify(values)).join(""));
});

test("cached separators preserve per-record escapes and mixed whitespace", async context => {
  const { shell } = setup({ env: { LC_ALL: "C.UTF-8", SEPARATORS: " \t一:" } });
  context.after(() => shell.dispose());
  const result = await shell.exec('IFS=$SEPARATORS; for ((i=0;i<3;i++)); do read -a values; args "${values[@]}"; done', {
    stdin: " \ta\\一b一 : c\t\n \ta一b一 : c\t\n \ta\\一b一 : c\t\n",
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, [["a一b", "", "c"], ["a", "b", "", "c"], ["a一b", "", "c"]].map(values => JSON.stringify(values)).join(""));
});

test("separator cache stays accounted after record release and is replaced and closed", async () => {
  const budget = new Budget(defaultLimits);
  const input = new ShellInput(toByteSource("a一b\n".repeat(4)), budget);
  try {
    const usage = [];
    for (const separators of ["一", "一", "丁", "丁"]) {
      const record = await input.line(true);
      try {
        const fields = await record.fields(separators);
        assert.deepEqual(fields.map(field => shellValueText(field.value)), separators === "一" ? ["a", "b"] : ["a一b"]);
      } finally { await record.release(); }
      usage.push(budget.values.usage);
    }
    assert.ok(usage[0]!.bytes > 0);
    assert.ok(usage[0]!.slots > 0);
    assert.deepEqual(usage, Array(4).fill(usage[0]));
    await input.close();
    assert.deepEqual(budget.values.usage, { bytes: 0, slots: 0 });
  } finally { await input.close(); budget.close(); budget.values.close(); }
});


test("borrowed read views reuse the owner cache until EOF cleanup", async context => {
  const budget = new Budget(defaultLimits);
  const input = new ShellInput(toByteSource("a一b\n".repeat(2)), budget);
  const add = Set.prototype.add;
  let insertions = 0;
  context.mock.method(Set.prototype, "add", function (this: Set<unknown>, value: unknown) {
    if (typeof value === "number" && value >= 16777216 && value < 34000000) insertions++;
    return add.call(this, value);
  });
  try {
    for (let index = 0; index < 3; index++) {
      const view = new ShellInput(input, budget);
      try {
        const record = await view.line(true);
        try {
          assert.equal(record.reason, index === 2 ? "eof" : "delimiter");
          assert.deepEqual((await record.fields("一")).map(field => shellValueText(field.value)), index === 2 ? [] : ["a", "b"]);
        } finally { await record.release(); }
      } finally { await view.close(); }
      assert.ok(budget.values.usage.bytes > 0);
    }
    assert.equal(insertions, 1);
    await input.close();
    assert.deepEqual(budget.values.usage, { bytes: 0, slots: 0 });
  } finally { await input.close(); budget.close(); budget.values.close(); }
});

test("separator cache keys preserve distinct invalid IFS bytes", async () => {
  const budget = new Budget(defaultLimits);
  const input = new ShellInput(toByteSource(Uint8Array.from([97, 255, 98, 10, 97, 254, 98, 10])), budget);
  try {
    for (const byte of [255, 254]) {
      const record = await input.line(true);
      try {
        const fields = await record.fields(shellValueFromBytes(Uint8Array.of(byte)));
        assert.deepEqual(fields.map(field => shellValueText(field.value)), ["a", "b"]);
      } finally { await record.release(); }
    }
  } finally { await input.close(); budget.close(); budget.values.close(); }
});

for (const limit of ["maxExpansionBytes", "maxExpansionFields"] as const) {
  test(`separator cache respects ${limit} and releases failed construction`, async () => {
    const budget = new Budget({ ...defaultLimits, [limit]: limit === "maxExpansionBytes" ? 4096 : 32 });
    const input = new ShellInput(toByteSource("a一b\n"), budget);
    try {
      const record = await input.line(true);
      try {
        const separators = Array.from({ length: 128 }, (_, index) => String.fromCodePoint(0x4e00 + index)).join("");
        await assert.rejects(record.fields(separators), error => error instanceof Error && error.message.includes(limit));
      } finally { await record.release(); }
      assert.deepEqual(budget.values.usage, { bytes: 0, slots: 0 });
    } finally {
      try { await input.close(); } catch (error) { assert.equal(error, budget.signal.reason); }
      budget.close(); budget.values.close();
    }
  });
}

test("releasing a record cancels separator construction without retaining a partial cache", async () => {
  const budget = new Budget(defaultLimits);
  const input = new ShellInput(toByteSource("a一b\n"), budget);
  try {
    const record = await input.line(true);
    const separators = Array.from({ length: 2048 }, (_, index) => String.fromCodePoint(0x4e00 + index)).join("");
    const splitting = record.fields(separators);
    const closing = record.release();
    await assert.rejects(splitting, /closed/);
    await closing;
    assert.deepEqual(budget.values.usage, { bytes: 0, slots: 0 });
  } finally { await input.close(); budget.close(); budget.values.close(); }
});

test("replacing a cache during an active split keeps both tables accounted", async () => {
  const budget = new Budget(defaultLimits);
  const word = "x".repeat(2048);
  const input = new ShellInput(toByteSource(`${word}一tail\na丁b\n`), budget);
  try {
    const first = await input.line(true);
    const second = await input.line(true);
    try {
      const splitting = first.fields("一");
      assert.deepEqual((await second.fields("丁")).map(field => shellValueText(field.value)), ["a", "b"]);
      const retained = budget.values.usage;
      assert.deepEqual((await splitting).map(field => shellValueText(field.value)), [word, "tail"]);
      await first.release();
      await second.release();
      assert.ok(budget.values.usage.bytes > 0);
      assert.ok(budget.values.usage.bytes < retained.bytes);
      await input.close();
      assert.deepEqual(budget.values.usage, { bytes: 0, slots: 0 });
    } finally { await first.release(); await second.release(); }
  } finally { await input.close(); budget.close(); budget.values.close(); }
});
