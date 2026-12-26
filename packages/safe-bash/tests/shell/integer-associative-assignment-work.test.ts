import assert from "node:assert/strict";
import { test } from "node:test";
import { IndexedBinding } from "../../src/shell/arrays/bindings.js";
import { ArrayFailure } from "../../src/shell/arrays/ledger.js";
import { StateMonitor } from "../../src/shell/arrays/state.js";
import { setup } from "./helpers.js";

for (const size of [64, 256, 1024]) {
  for (const update of ["m[key0]=$i", "m[key0]+=1", "((m[key0]++))", "m[new$i]=$i", "m[new$i]+=1", "((m[new$i]++))"]) {
    test(`${update} does not copy ${size} unrelated integer associative entries`, async context => {
      const { shell } = setup();
      context.after(() => shell.dispose());
      let measuring = false;
      let copiedKeys = 0;
      let copiedValues = 0;
      const copy = IndexedBinding.prototype.copy;
      context.mock.method(IndexedBinding.prototype, "copy", function(this: IndexedBinding, ...args: Parameters<typeof copy>) {
        if (measuring) { copiedKeys += this.keys.size; copiedValues += this.values.size; }
        return copy.apply(this, args);
      });
      shell.register({ name: "begin", execute() { measuring = true; return { exitCode: 0 }; } });
      shell.register({ name: "end", execute() { measuring = false; return { exitCode: 0 }; } });
      const result = await shell.exec(`declare -Ai m=(); for ((i=0;i<${size};i++)); do m[key$i]=0; done;
        begin; for ((i=0;i<32;i++)); do ${update}; done; end;
        sum=0; for value in "\${m[@]}"; do ((sum+=value)); done;
        say "\${#m[@]} \${m[key0]} \${m[key${size - 1}]} $sum"`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const newKeys = update.includes("new");
      const target = newKeys ? 0 : update === "m[key0]=$i" ? 31 : 32;
      const sum = newKeys ? update === "m[new$i]=$i" ? 496 : 32 : target;
      assert.equal(result.stdout, `${size + (newKeys ? 32 : 0)} ${target} 0 ${sum}\n`);
      assert.equal(copiedKeys, 0, "updates must not copy sibling keys");
      assert.equal(copiedValues, 0, "updates must not copy sibling values");
    });
  }
}

// Recorded with GNU Bash; no native subprocesses are needed by these tests.
for (const [name, source, stdout] of [
  ["value and key order", "declare -Ai m=([key]=10 [sibling]=20); i=0; m[key$((i++))]=\"$((m[sibling]=7))\"; say \"$i ${m[key0]} ${m[sibling]} ${#m[@]}\"", "1 7 7 3\n"],
  ["rhs arithmetic side effects", "declare -Ai m=([key]=10 [sibling]=20); m[key]+=\"m[key]=7, m[sibling]+2\"; m[new]=\"m[sibling]=99, m[key]+1\"; say \"${m[key]} ${m[sibling]} ${m[new]}\"", "32 99 33\n"],
  ["key arithmetic side effects", "declare -Ai m=([key0]=10 [sibling]=20); i=0; m[key$((i++,m[sibling]=7,0))]=\"m[sibling]+i\"; say \"$i ${m[key0]} ${m[sibling]}\"", "1 8 7\n"],
  ["nameref", "declare -Ai m=([key]=10 [sibling]=20); declare -n ref=m; ref[key]+=3; ((ref[key]++)); ref[new]=2+3; say \"${m[key]} ${m[sibling]} ${m[new]}\"", "14 20 5\n"],
  ["local inheritance", "declare -Ai m=([key]=10 [sibling]=20); f(){ local -I m; m[key]+=3; m[new]=4; say \"${m[key]} ${m[sibling]} ${m[new]}\"; }; f; say \"${m[key]} ${m[sibling]} ${m[new]-absent}\"", "13 20 4\n10 20 absent\n"],
  ["subshell isolation", "declare -Ai m=([key]=10 [sibling]=20); (m[key]+=3; m[new]=4; say \"${m[key]} ${m[sibling]} ${m[new]}\"); say \"${m[key]} ${m[sibling]} ${m[new]-absent}\"", "13 20 4\n10 20 absent\n"],
  ["previous value conversion", "declare -A m=([key]=\"1+2\" [sibling]=20); declare -i m; m[key]+=4; say \"${m[key]} ${m[sibling]}\"", "7 20\n"],
] as const) test(`integer associative publication preserves ${name}`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(source);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, stdout);
});

for (const key of ["key", "new"]) test(`failed integer conversion preserves associative ${key}`, async context => {
  const { shell } = setup();
  const session = shell.createSession();
  context.after(async () => { await session.dispose(); await shell.dispose(); });
  assert.equal((await session.exec("declare -Ai m=([key]=10 [sibling]=20)")).exitCode, 0);
  const failed = await session.exec(`m[${key}]="m[sibling]=7, 1/0"`);
  assert.equal(failed.exitCode, 1);
  assert.match(failed.stderr, /division by 0/u);
  const result = await session.exec('say "${#m[@]} ${m[key]} ${m[sibling]} ${m[new]-absent}"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "2 10 7 absent\n");
});

test("integer associative updates copy a retained binding once", async context => {
  const { shell } = setup();
  let snapshot: IndexedBinding | undefined;
  let copiedKeys = 0;
  let copiedValues = 0;
  const copy = IndexedBinding.prototype.copy;
  context.mock.method(IndexedBinding.prototype, "copy", function(this: IndexedBinding, ...args: Parameters<typeof copy>) {
    copiedKeys += this.keys.size;
    copiedValues += this.values.size;
    return copy.apply(this, args);
  });
  const prepare = StateMonitor.prototype.prepareTypedPublication;
  context.mock.method(StateMonitor.prototype, "prepareTypedPublication", async function(this: StateMonitor, ...args: Parameters<typeof prepare>) {
    const result = await prepare.apply(this, args);
    const current = this.store?.get("m");
    if (args[0] === "m" && !snapshot && current?.values.size === 2) snapshot = current.retain();
    return result;
  });
  shell.register({ name: "inspect", execute() {
    assert.ok(snapshot);
    assert.deepEqual([...snapshot.keys.values()].map(entry => [entry.text.value, snapshot!.get(entry.index)]), [["key", "10"], ["sibling", "20"]]);
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec('declare -Ai m=([key]=10 [sibling]=20); m[key]+=3; m[new]=4; inspect; say "${m[key]} ${m[sibling]} ${m[new]}"');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "13 20 4\n");
    assert.ok(snapshot);
    assert.equal(copiedKeys, 2);
    assert.equal(copiedValues, 2);
  } finally { await snapshot?.release(); await shell.dispose(); }
});

test("integer associative updates preserve saved sessions and independent restores", async context => {
  const { shell } = setup();
  const session = shell.createSession();
  context.after(async () => { await session.dispose(); await shell.dispose(); });
  assert.equal((await session.exec("declare -Ai m=([key]=10 [sibling]=20)")).exitCode, 0);
  const saved = session.state;
  const read = 'say "${#m[@]} ${m[key]} ${m[sibling]} ${m[new]-absent}"';
  const updated = await session.exec(`m[key]+=3; m[new]=4; ${read}`);
  assert.equal(updated.exitCode, 0, updated.stderr);
  assert.equal(updated.stdout, "3 13 20 4\n");
  for (const state of [saved, JSON.parse(JSON.stringify(saved))]) {
    const restored = await shell.exec(read, { state });
    assert.equal(restored.exitCode, 0, restored.stderr);
    assert.equal(restored.stdout, "2 10 20 absent\n");
    const fork = await shell.exec(`((m[key]++)); ${read}`, { state });
    assert.equal(fork.exitCode, 0, fork.stderr);
    assert.equal(fork.stdout, "2 11 20 absent\n");
  }
  assert.equal((await session.exec(read)).stdout, "3 13 20 4\n");
});

for (const key of ["key", "new"]) {
  for (const failure of ["allocation", "shared", "cancellation"] as const) {
    test(`integer associative ${key} rolls back on ${failure}`, async context => {
      const { shell } = setup();
      const controller = new AbortController();
      const reason = new Error("stop integer publication");
      let snapshot: IndexedBinding | undefined;
      let pending: Awaited<ReturnType<IndexedBinding["stageKeyIndex"]>>["pendingKey"];
      let armed = false;
      let staged = false;
      shell.register({ name: "arm", execute() { armed = true; return { exitCode: 0 }; } });
      const stage = IndexedBinding.prototype.stageKeyIndex;
      context.mock.method(IndexedBinding.prototype, "stageKeyIndex", async function(this: IndexedBinding, ...args: Parameters<typeof stage>) {
        const result = await stage.apply(this, args);
        if (!armed) return result;
        staged = true;
        pending = result.pendingKey;
        if (failure === "shared") snapshot = this.retain();
        else if (failure === "cancellation") controller.abort(reason);
        else {
          const reserve = this.owner.reserve;
          context.mock.method(this.owner, "reserve", function(this: IndexedBinding["owner"], ...requests: Parameters<typeof reserve>) {
            if (requests[0]?.slots === 1) throw new ArrayFailure("allocation refused");
            return reserve.apply(this, requests);
          });
        }
        return result;
      });
      try {
        const execution = shell.exec(`declare -Ai m=([key]=10 [sibling]=20); arm; m[${key}]=99;
          say "\${#m[@]} \${m[key]} \${m[sibling]} \${m[new]-absent}"`, { signal: controller.signal });
        if (failure === "cancellation") await assert.rejects(execution, error => error === reason);
        else {
          const result = await execution;
          assert.equal(result.exitCode, 0, result.stderr);
          assert.match(result.stderr, failure === "shared" ? /stale binding/u : /allocation refused/u);
          assert.equal(result.stdout, "2 10 20 absent\n");
        }
        assert.equal(staged, true);
        if (key === "new") {
          assert.ok(pending);
          assert.equal(pending.admission.released, true);
          assert.equal(pending.text.references, 0);
        }
      } finally { await snapshot?.release(); await shell.dispose(); }
    });
  }
}
