import assert from "node:assert/strict";
import test from "node:test";
import { createPrintfCommand } from "../../src/commands/printf/index.js";
import { IndexedBinding } from "../../src/shell/arrays/bindings.js";
import { ArrayFailure } from "../../src/shell/arrays/ledger.js";
import { StateMonitor } from "../../src/shell/arrays/state.js";
import { setup } from "./helpers.js";

for (const attribute of ["", "i", "u", "l"]) {
  for (const stride of [1, 9]) {
    for (const existing of [false, true]) {
      test(`indexed -a${attribute} stride ${stride} ${existing ? "replacement" : "insertion"} writes only changed slots`, async t => {
        const { shell } = setup();
        const session = shell.createSession();
        t.after(async () => { await session.dispose(); await shell.dispose(); });
        let copies = 0;
        let copiedValues = 0;
        const copy = IndexedBinding.prototype.copy;
        t.mock.method(IndexedBinding.prototype, "copy", function(this: IndexedBinding, ...args: Parameters<typeof copy>) {
          copies++;
          copiedValues += this.values.size;
          return copy.apply(this, args);
        });
        for (const size of [8, 64]) {
          const values = Array.from({ length: size }, (_, i) => `[${i * stride}]=${attribute === "i" ? i : `v${i}`}`).join(" ");
          assert.equal((await session.exec(`declare -a${attribute} a=(${values}); declare -n ref=a`)).exitCode, 0);
          copies = copiedValues = 0;
          const index = existing ? "0" : `${size * stride}+i`;
          const value = attribute === "i" ? "$i" : "MiX$i";
          const result = await session.exec(`for ((i=0;i<4;i++)); do ref[${index}]="${value}"; ref[${index}]+=1; done; say "\${#a[@]} \${a[${existing ? 0 : size * stride + 3}]} \${a[${(size - 1) * stride}]}"`);
          // GNU Bash 5.2.21: changing replacement followed by +=, through a nameref.
          const changed = attribute === "i" ? "4" : attribute === "u" ? "MIX31" : attribute === "l" ? "mix31" : "MiX31";
          const sibling = attribute === "i" ? `${size - 1}` : `${attribute === "u" ? "V" : "v"}${size - 1}`;
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, `${size + (existing ? 0 : 4)} ${changed} ${sibling}\n`);
          assert.deepEqual({ copies, copiedValues }, { copies: 0, copiedValues: 0 });
        }
      });
    }
  }
}

// Recorded with GNU Bash 5.2.21 and LC_ALL=C.
for (const [name, source, stdout] of [
  ["expansion before index arithmetic", 'declare -au a=([0]=old [9]=keep); i=0; a[i++]="${a[18]:=tail}-$i"; printf "%s|%s|%s|%s\\n" "$i" "${a[0]}" "${a[9]}" "${a[-1]}"', "1|TAIL-0|KEEP|TAIL\n"],
  ["negative indices and sparse maxima", 'declare -al a=([0]=OLD [9]=KEEP); a[-1]+=TAIL; a[18]=NEXT; a[-2]=NEAR; printf "%s|%s|%s|%s\\n" "${!a[@]}" "${a[@]}" "${#a[@]}" "${a[-1]}"', "0|9|17|18\nold|keeptail|near|next\n4|next||\n"],
  ["concatenate before conversion", 'declare -a a=(MiXeD UnChAnGeD); declare -u a; a[0]+=tail; a[2]=next; printf "%s|%s|%s\\n" "${a[0]}" "${a[1]}" "${a[2]}"', "MIXEDTAIL|UnChAnGeD|NEXT\n"],
  ["compound arithmetic and append", 'declare -al a=([0]=OLD [9]=KEEP); i=0; a+=([i++]+=TAIL [18]=NEXT); printf "%s|%s|%s|%s\\n" "$i" "${a[0]}" "${a[9]}" "${a[-1]}"', "1|oldtail|keep|next\n"],
] as const) test(`case indexed publication preserves ${name}`, async t => {
  const { shell } = setup({ env: { LC_ALL: "C" } });
  shell.register(createPrintfCommand());
  t.after(() => shell.dispose());
  const result = await shell.exec(source);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, stdout);
});

for (const attribute of ["u", "l"]) {
  test(`case -${attribute} indexed writes isolate saved sessions and subshells`, async t => {
    const { shell } = setup();
    const session = shell.createSession();
    t.after(async () => { await session.dispose(); await shell.dispose(); });
    assert.equal((await session.exec(`declare -a${attribute} a=([0]=old [9]=kept); declare -n ref=a`)).exitCode, 0);
    const saved = session.state;
    const savedJSON = JSON.stringify(saved);
    const read = 'say "${a[0]} ${a[9]} ${a[18]-missing}"';
    const result = await session.exec(`(ref[0]+=child; ref[18]=child; ${read}); ${read}; ref+=([0]+=parent); ref[18]=parent; ${read}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, attribute === "u" ? "OLDCHILD KEPT CHILD\nOLD KEPT missing\nOLDPARENT KEPT PARENT\n" : "oldchild kept child\nold kept missing\noldparent kept parent\n");
    assert.equal(JSON.stringify(saved), savedJSON);
    for (const state of [saved, JSON.parse(savedJSON)]) {
      const restored = await shell.exec(`ref[0]+=branch; ref[18]=branch; ${read}`, { state });
      assert.equal(restored.exitCode, 0, restored.stderr);
      assert.equal(restored.stdout, attribute === "u" ? "OLDBRANCH KEPT BRANCH\n" : "oldbranch kept branch\n");
    }
    assert.equal(JSON.stringify(saved), savedJSON);
    assert.equal((await session.exec(read)).stdout, attribute === "u" ? "OLDPARENT KEPT PARENT\n" : "oldparent kept parent\n");
  });

  for (const index of [0, 18]) {
    test(`case -${attribute} indexed allocation failure at ${index} preserves values and maximum`, async t => {
      const { shell } = setup();
      const session = shell.createSession();
      t.after(async () => { await session.dispose(); await shell.dispose(); });
      assert.equal((await session.exec(`declare -a${attribute} a=([0]=old [9]=kept)`)).exitCode, 0);
      let refused = false;
      const prepare = StateMonitor.prototype.prepareTypedPublication;
      t.mock.method(StateMonitor.prototype, "prepareTypedPublication", async function(this: StateMonitor, ...args: Parameters<typeof prepare>) {
        const result = await prepare.apply(this, args);
        const binding = this.store?.get("a");
        if (args[0] === "a" && binding) {
          const reserve = binding.owner.reserve;
          t.mock.method(binding.owner, "reserve", function(this: IndexedBinding["owner"], ...requests: Parameters<typeof reserve>) {
            if (!refused && requests[0]?.slots === 1 && requests[0]?.metadata === 32) {
              refused = true;
              throw new ArrayFailure("allocation refused");
            }
            return reserve.apply(this, requests);
          });
        }
        return result;
      });
      const failed = await session.exec(`a[${index}]=next`);
      assert.equal(refused, true);
      assert.equal(failed.exitCode, 1);
      assert.match(failed.stderr, /allocation refused/u);
      const result = await session.exec('say "${#a[@]} ${a[0]} ${a[-1]} ${a[18]-missing}"');
      assert.equal(result.stdout, attribute === "u" ? "2 OLD KEPT missing\n" : "2 old kept missing\n");
    });
  }

  test(`case -${attribute} indexed readonly and invalid negative writes preserve the array`, async t => {
    const { shell } = setup();
    const session = shell.createSession();
    t.after(async () => { await session.dispose(); await shell.dispose(); });
    assert.equal((await session.exec(`declare -a${attribute} a=([0]=old [9]=kept)`)).exitCode, 0);
    assert.equal((await session.exec('a[-11]=next')).exitCode, 1);
    assert.equal((await session.exec('readonly a; a[0]=next')).exitCode, 1);
    const result = await session.exec('say "${#a[@]} ${a[0]} ${a[-1]}"');
    assert.equal(result.stdout, attribute === "u" ? "2 OLD KEPT\n" : "2 old kept\n");
  });
}
