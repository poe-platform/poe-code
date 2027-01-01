import assert from "node:assert/strict";
import test from "node:test";
import { createPrintfCommand } from "../../src/commands/printf/index.js";
import { IndexedBinding } from "../../src/shell/arrays/bindings.js";
import { ArrayFailure } from "../../src/shell/arrays/ledger.js";
import { StateMonitor } from "../../src/shell/arrays/state.js";
import { setup } from "./helpers.js";

for (const attribute of ["u", "l"]) {
  for (const compound of [false, true]) {
    for (const existing of [false, true]) {
      test(`case -${attribute} ${compound ? "compound" : "element"} ${existing ? "replacement" : "insertion"} stages only changed records`, async t => {
        const { shell } = setup();
        const session = shell.createSession();
        t.after(async () => { await session.dispose(); await shell.dispose(); });
        let copiedKeys = 0;
        let copiedValues = 0;
        const copy = IndexedBinding.prototype.copy;
        t.mock.method(IndexedBinding.prototype, "copy", function(this: IndexedBinding, ...args: Parameters<typeof copy>) {
          copiedKeys += this.keys.size;
          copiedValues += this.values.size;
          return copy.apply(this, args);
        });
        for (const size of [8, 64]) {
          assert.equal((await session.exec(`declare -A${attribute} a=(${Array.from({ length: size }, (_, i) => `[k${i}]=v${i}`).join(" ")}); declare -n ref=a`)).exitCode, 0);
          copiedKeys = copiedValues = 0;
          const key = existing ? "k0" : '"tail$i"';
          const replace = compound ? `ref+=([${key}]="CoUnTeR++")` : `ref[${key}]="CoUnTeR++"`;
          const append = compound ? `ref+=([${key}]+=x)` : `ref[${key}]+=x`;
          const result = await session.exec(`for ((i=0;i<4;i++)); do ${replace}; ${append}; done; say "\${#a[@]} \${a[${existing ? "k0" : "tail3"}]} \${a[k${size - 1}]}"`);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, `${size + (existing ? 0 : 4)} ${attribute === "u" ? "COUNTER++X V" : "counter++x v"}${size - 1}\n`);
          assert.deepEqual({ copiedKeys, copiedValues }, { copiedKeys: 0, copiedValues: 0 });
        }
      });
    }

    test(`case -${attribute} ${compound ? "compound" : "element"} updates copy a retained table once`, async t => {
      const { shell } = setup();
      let saved: IndexedBinding | undefined;
      let copies = 0;
      const copy = IndexedBinding.prototype.copy;
      t.mock.method(IndexedBinding.prototype, "copy", function(this: IndexedBinding, ...args: Parameters<typeof copy>) {
        copies++;
        return copy.apply(this, args);
      });
      const prepare = StateMonitor.prototype.prepareTypedPublication;
      t.mock.method(StateMonitor.prototype, "prepareTypedPublication", async function(this: StateMonitor, ...args: Parameters<typeof prepare>) {
        const result = await prepare.apply(this, args);
        const current = this.store?.get("a");
        if (args[0] === "a" && !saved && current?.values.size === 2) saved = current.retain();
        return result;
      });
      shell.register({ name: "inspect", execute() {
        assert.ok(saved);
        assert.deepEqual([...saved.keys.values()].map(entry => [entry.text.value, saved!.get(entry.index)]), [["key", attribute === "u" ? "OLD" : "old"], ["sibling", attribute === "u" ? "KEPT" : "kept"]]);
        return { exitCode: 0 };
      } });
      try {
        const result = await shell.exec(`declare -A${attribute} a=([key]=old [sibling]=kept); ${compound ? 'a+=([key]+=tail); a+=([new]=next)' : 'a[key]+=tail; a[new]=next'}; inspect; say "\${a[key]} \${a[sibling]} \${a[new]}"`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, attribute === "u" ? "OLDTAIL KEPT NEXT\n" : "oldtail kept next\n");
        assert.ok(saved);
        assert.equal(copies, 1);
      } finally { await saved?.release(); await shell.dispose(); }
    });
  }
}

// Recorded with GNU Bash 5.2.21 and LC_ALL=C.
for (const [name, source, stdout] of [
  [
    "element expansion order",
    "declare -Au a=([key]=old [sibling]=keep); i=0; a[\"key$((i++))\"]=\"${a[sibling]:=wrong}-$i\"; printf \"%s|%s|%s\\n\" \"$i\" \"${a[key0]}\" \"${a[sibling]}\"",
    "1|KEEP-0|KEEP\n"
  ],
  [
    "compound expansion order",
    "declare -Al a=([key]=OLD [sibling]=KEEP); i=0; a+=([\"key$((i++))\"]=\"${a[sibling]}\" [next]=\"${a[key0]}\"); printf \"%s|%s|%s|%s\\n\" \"$i\" \"${a[key0]}\" \"${a[next]}\" \"${a[sibling]}\"",
    "1|keep|keep|keep\n"
  ],
  [
    "concatenate before conversion",
    "declare -A a=([key]=MiXeD [sibling]=UnChAnGeD); declare -u a; a[key]+=tail; a+=([new]=next); printf \"%s|%s|%s\\n\" \"${a[key]}\" \"${a[sibling]}\" \"${a[new]}\"",
    "MIXEDTAIL|UnChAnGeD|NEXT\n"
  ],
  [
    "pair append",
    "declare -Al a=([key]=OLD [sibling]=KEEP); a+=(key NEXT new TAIL); printf \"%s|%s|%s\\n\" \"${a[key]}\" \"${a[sibling]}\" \"${a[new]}\"",
    "next|keep|tail\n"
  ]
] as const) test(`case associative publication preserves ${name}`, async t => {
  const { shell } = setup({ env: { LC_ALL: "C" } });
  shell.register(createPrintfCommand());
  t.after(() => shell.dispose());
  const result = await shell.exec(source);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, stdout);
});

// Recorded with GNU Bash 5.2.21, including invalid UTF-8 bytes.
for (const [attribute, locale, hex] of [
  ["u", "C", "415ac3a9c389ff4259c3a9c389fe7c4b4550547c4358c3a9c389ff"],
  ["u", "C.UTF-8", "415ac389c389ff4259c389c389fe7c4b4550547c4358c389c389ff"],
  ["l", "C", "617ac3a9c389ff6279c3a9c389fe7c6b6570747c6378c3a9c389ff"],
  ["l", "C.UTF-8", "617ac3a9c3a9ff6279c3a9c3a9fe7c6b6570747c6378c3a9c3a9ff"],
] as const) test(`case -${attribute} associative bytes in ${locale}`, async t => {
  const { shell } = setup({ env: { LC_ALL: locale } });
  shell.register(createPrintfCommand());
  t.after(() => shell.dispose());
  const result = await shell.exec(`declare -A${attribute} a=([key]=$'aZéÉ\\xff' [sibling]=KePt); a[key]+=$'bYéÉ\\xfe'; a+=([new]=$'cXéÉ\\xff'); printf '%s|%s|%s' "\${a[key]}" "\${a[sibling]}" "\${a[new]}"`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), hex);
});

for (const attribute of ["u", "l"]) {
  test(`case -${attribute} associative writes isolate saved sessions and subshells`, async t => {
    const { shell } = setup();
    const session = shell.createSession();
    t.after(async () => { await session.dispose(); await shell.dispose(); });
    assert.equal((await session.exec(`declare -A${attribute} a=([key]=old [sibling]=kept)`)).exitCode, 0);
    const saved = session.state;
    const savedJSON = JSON.stringify(saved);
    const read = 'say "${a[key]} ${a[sibling]} ${a[new]-missing}"';
    const result = await session.exec(`(a[key]+=child; a+=([new]=child); ${read}); ${read}; a+=([key]+=parent); a[new]=parent; ${read}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, attribute === "u" ? "OLDCHILD KEPT CHILD\nOLD KEPT missing\nOLDPARENT KEPT PARENT\n" : "oldchild kept child\nold kept missing\noldparent kept parent\n");
    assert.equal(JSON.stringify(saved), savedJSON);
    const restored = await shell.exec(read, { state: saved });
    assert.equal(restored.exitCode, 0, restored.stderr);
    assert.equal(restored.stdout, attribute === "u" ? "OLD KEPT missing\n" : "old kept missing\n");
  });

  for (const compound of [false, true]) {
    for (const key of ["key", "new"]) {
      test(`case -${attribute} ${compound ? "compound" : "element"} ${key} allocation failure preserves the table`, async t => {
        const { shell } = setup();
        t.after(() => shell.dispose());
        let refused = false;
        let pending: Awaited<ReturnType<IndexedBinding["stageKeyIndex"]>>["pendingKey"];
        const stage = IndexedBinding.prototype.stageKeyIndex;
        t.mock.method(IndexedBinding.prototype, "stageKeyIndex", async function(this: IndexedBinding, ...args: Parameters<typeof stage>) {
          const result = await stage.apply(this, args);
          pending = result.pendingKey;
          const reserve = this.owner.reserve;
          t.mock.method(this.owner, "reserve", function(this: IndexedBinding["owner"], ...requests: Parameters<typeof reserve>) {
            if (!refused && requests[0]?.slots === 1 && requests[0]?.metadata === 32) {
              refused = true;
              throw new ArrayFailure("allocation refused");
            }
            return reserve.apply(this, requests);
          });
          return result;
        });
        const result = await shell.exec(`declare -A${attribute} a=([key]=old [sibling]=kept); ${compound ? `a+=([${key}]=next)` : `a[${key}]=next`}; say "\${#a[@]} \${a[key]} \${a[sibling]} \${a[new]-missing}"`);
        assert.equal(refused, true);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.match(result.stderr, /allocation refused/u);
        assert.equal(result.stdout, attribute === "u" ? "2 OLD KEPT missing\n" : "2 old kept missing\n");
        if (key === "new") {
          assert.ok(pending);
          assert.equal(pending.admission.released, true);
          assert.equal(pending.text.references, 0);
        }
      });
    }
  }
}
