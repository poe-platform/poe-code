import assert from "node:assert/strict";
import test from "node:test";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

for (const size of [32, 256]) {
  test(`literal case dispatch grows with arms plus visits (${size} arms)`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const visits = size * 2;
    const arms = Array.from({ length: size }, (_, i) => `item${i}) hit=${i};;`).join("\n");
    let checks = 0;
    const original = String.prototype.startsWith;
    const probe = context.mock.method(String.prototype, "startsWith", function (this: string, search: string, position?: number) {
      if (search === "~" && original.call(this, "item")) checks++;
      return original.call(this, search, position);
    });
    const result = await shell.exec(`sum=0; for ((i=0;i<${visits};i++)); do case item$((i%${size})) in ${arms} esac; ((sum+=hit)); done; say "$sum"`);
    probe.mock.restore();
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${size * (size - 1)}\n`);
    context.diagnostic(`${size} arms, ${visits} visits: ${checks} pattern/subject checks`);
    assert.ok(checks <= 3 * (size + visits), `repeated arm scans: ${checks}`);
  });
}

test("literal indexes preserve duplicates, alternatives and intervening pattern order", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    for dynamic in item3 item4; do
      for subject in item0 item1 item2 item3 item4 item5 absent; do
        case "$subject" in
          item0|item1) say first;;
          item1) say duplicate;;
          item2*) say wildcard;;
          item2) say shadowed;;
          item3) say before-dynamic;;
          $dynamic) say dynamic;;
          item4|item5) say after-dynamic;;
          item5) say duplicate-tail;;
          *) say miss;;
        esac
      done
    done
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "first\nfirst\nwildcard\nbefore-dynamic\nafter-dynamic\nafter-dynamic\nmiss\nfirst\nfirst\nwildcard\nbefore-dynamic\ndynamic\nafter-dynamic\nmiss\n");
});

test("cached literal runs observe matching options and byte locales", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    for option in -u -s -u; do
      shopt "$option" nocasematch extglob
      for LC_ALL in C.UTF-8 C; do
        for subject in item0 ITEM1 é absent; do
          case "$subject" in item0) say zero;; item1) say one;; é) say unicode;; *) say miss;; esac
        done
      done
    done
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "zero\nmiss\nunicode\nmiss\n".repeat(2) + "zero\none\nunicode\nmiss\n".repeat(2) + "zero\nmiss\nunicode\nmiss\n".repeat(2));
});

test("literal indexes retain cumulative work through the first match", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const script = "case item2 in item0) :;; item1) :;; item2) :;; item3) :;; esac";
  await assert.rejects(shell.exec(script, { limits: { maxExpansionBytes: 32 } }),
    error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
  const result = await shell.exec(script, { limits: { maxExpansionBytes: 33 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
});


test("indexed misses retain work when resuming a dynamic pattern", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const prefix = Array.from({ length: 30 }, (_, i) => `item${i}) :;;`).join(" ");
  const suffix = `"$(say ${"p".repeat(30)})") :;;`;
  for (const arms of [prefix, suffix]) {
    const result = await shell.exec(`case absent in ${arms} esac`, { limits: { maxExpansionBytes: 400 } });
    assert.equal(result.exitCode, 0, result.stderr);
  }
  await assert.rejects(shell.exec(`case absent in ${prefix} ${suffix} esac`, { limits: { maxExpansionBytes: 400 } }),
    error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
});

test("case statements larger than the index bound still dispatch normally", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const arms = Array.from({ length: 8193 }, (_, i) => `item${i}) hit=${i};;`).join(" ");
  const result = await shell.exec(`case item8192 in ${arms} esac; say "$hit"`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "8192\n");
});

test("repeated indexed dispatch remains cancellable", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const controller = new AbortController();
  const arms = Array.from({ length: 256 }, (_, i) => `item${i}) :;;`).join(" ");
  const pending = shell.exec(`while :; do case absent in ${arms} esac; done`, { signal: controller.signal });
  const timer = setTimeout(() => controller.abort(false), 0);
  try { await assert.rejects(pending, error => error === false); }
  finally { clearTimeout(timer); }
});
