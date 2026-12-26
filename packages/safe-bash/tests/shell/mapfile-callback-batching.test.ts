import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import test from "node:test";
import { IndexedBinding } from "../../src/shell/arrays/bindings.js";
import { setup } from "./helpers.js";

for (const callbacks of [false, true]) test(`mapfile avoids per-record promises between callback boundaries (callbacks=${callbacks})`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const counts: number[][] = [];
  for (const lines of [256, 2048]) {
    const pair: number[] = [];
    for (const flags of ["", `-C mark -c ${callbacks ? lines / 2 : 100000}`]) {
      let promises = 0;
      const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
      try {
        hook.enable();
        const result = await shell.exec(`mark() { say "$1:$2:\${#rows[@]}"; }; mapfile -t ${flags} rows; say "$? \${#rows[@]}"`, { stdin: "aa\n".repeat(lines) });
        hook.disable();
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, (flags && callbacks ? `${lines / 2 - 1}:aa:${lines / 2 - 1}\n${lines - 1}:aa:${lines - 1}\n` : "") + `0 ${lines}\n`);
        pair.push(promises);
      } finally { hook.disable(); }
    }
    counts.push(pair);
  }
  context.diagnostic(`promise counts [plain, configured]: ${JSON.stringify(counts)}`);
  const overhead = counts.map(([plain, configured]) => configured! - plain!);
  assert.ok(overhead[1]! < overhead[0]! + 512, `per-record callback overhead: ${overhead.join(", ")}`);
  if (!callbacks) assert.ok(overhead[1]! < 512, `unused callback overhead: ${overhead[1]}`);
});

for (const { name, script, stdin, stdout } of [
  {
    name: "callback observes prior assignments and replaces contents",
    script: 'cb() { args "$1" "$2" "${rows[@]}"; rows=(changed); }; mapfile -t -C cb -c2 rows; args "${rows[@]}"',
    stdin: "a\nb\nc\nd\ne\n",
    stdout: '["1","b","a"]["3","d","changed","b","c"]["changed","d","e"]',
  },
  {
    name: "callback recreates a detached destination",
    script: 'cb() { if [[ $1 = 1 ]]; then unset rows; rows=(new); fi; }; mapfile -t -C cb -c2 rows; args "${rows[@]}"',
    stdin: "a\nb\nc\nd\ne\n",
    stdout: '["new","b","c","d","e"]',
  },
  {
    name: "callback restores a shadowed destination",
    script: 'cb() { local -a rows=(shadow); }; mapfile -t -C cb -c2 rows; args "${rows[@]}"',
    stdin: "a\nb\nc\nd\ne\n",
    stdout: '["a","b","c","d","e"]',
  },
  {
    name: "callback changes destination attributes",
    script: 'cb() { declare -gau rows; }; mapfile -t -C cb -c2 rows; args "${rows[@]}"',
    stdin: "a\nb\nc\nd\ne\n",
    stdout: '["a","B","C","D","E"]',
  },
  {
    name: "skip and count use collected records for callback boundaries",
    script: 'rows=(old keep); cb() { args "$1" "$2" "${rows[@]}"; }; mapfile -t -s3 -n3 -O2 -C cb -c2 rows; args "${rows[@]}"; pass',
    stdin: "skip1\nskip2\nskip3\na\nb\nc\ntail\n",
    stdout: '["3","b","old","keep","a"]["old","keep","a","b","c"]tail\n',
  },
  {
    name: "callback rebinds the input descriptor",
    script: 'say x >replacement; say y >>replacement; say z >>replacement; exec 3<&0; cb() { if [[ $1 = 1 ]]; then exec 3<replacement; fi; }; mapfile -t -u3 -C cb -c2 rows; args "${rows[@]}"',
    stdin: "a\nb\nstale\n",
    stdout: '["a","b","x","y","z"]',
  },
  {
    name: "deferred loop control retains every record",
    script: 'for x in 1 2; do mapfile -t -C "say callback; break; :" -c2 rows; say WRONG; done; args "${rows[@]}"; pass',
    stdin: "a\nb\nc\nd\ne\n",
    stdout: 'callback\n["a","b","c","d","e"]',
  },
  {
    name: "callback closes the input descriptor",
    script: 'exec 3<&0; cb() { exec 3<&-; }; mapfile -t -u3 -C cb -c2 rows; args "${rows[@]}"',
    stdin: "a\nb\nstale\n",
    stdout: '["a","b"]',
  },
]) test(`mapfile batching preserves ${name}`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(script, { stdin });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, stdout);
});

test("mapfile resumes against the current binding after callback-boundary copy-on-write", async context => {
  const { shell } = setup();
  const insert = IndexedBinding.prototype.insert;
  let snapshot: IndexedBinding | undefined;
  let inspected = false;
  shell.register({ name: "inspect", execute() {
    assert.ok(snapshot);
    assert.equal(snapshot.get(0), "first");
    assert.equal(snapshot.values.size, 1);
    inspected = true;
    return { exitCode: 0 };
  } });
  context.mock.method(IndexedBinding.prototype, "insert", function(this: IndexedBinding, ...args: Parameters<typeof insert>) {
    insert.apply(this, args);
    if (!snapshot && args[1]?.value === "first") snapshot = this.retain();
  });
  try {
    const result = await shell.exec('cb() { :; }; mapfile -t -C cb -c2 rows; inspect; args "${rows[@]}"', { stdin: "first\nsecond\nthird\n" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, '["first","second","third"]');
    assert.equal(inspected, true);
  } finally { await snapshot?.release(); await shell.dispose(); }
});
