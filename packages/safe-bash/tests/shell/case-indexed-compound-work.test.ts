import assert from "node:assert/strict";
import test from "node:test";
import { createPrintfCommand } from "../../src/commands/printf/index.js";
import { IndexedBinding } from "../../src/shell/arrays/bindings.js";
import { ArrayFailure } from "../../src/shell/arrays/ledger.js";
import { StateMonitor } from "../../src/shell/arrays/state.js";
import { setup } from "./helpers.js";

for (const attribute of ["", "i", "u", "l", "x", "t", "ux", "lt"]) {
  for (const stride of [1, 9]) {
    for (const mode of ["suffix", "existing", "new"]) {
      test(`compound -a${attribute} ${mode} stride ${stride} stages only changed cells`, async t => {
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
          const updates = Array.from({ length: 4 }, (_, i) => {
            const index = mode === "suffix" ? "" : `[${mode === "existing" ? 0 : size * stride + i}]=`;
            return `ref+=(${index}"${attribute === "i" ? i : `MiX${i}`}" )`;
          }).join("; ");
          const result = await session.exec(`${updates}; say "\${#a[@]} \${a[${mode === "existing" ? 0 : -1}]} \${a[${(size - 1) * stride}]}"`);
          // GNU Bash 5.2: suffix/new writes grow by four; index zero is replaced.
          const changed = attribute === "i" ? "3" : attribute.includes("u") ? "MIX3" : attribute.includes("l") ? "mix3" : "MiX3";
          const sibling = attribute === "i" ? `${size - 1}` : `${attribute.includes("u") ? "V" : "v"}${size - 1}`;
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, `${size + (mode === "existing" ? 0 : 4)} ${changed} ${sibling}\n`);
          assert.deepEqual({ copies, copiedValues }, { copies: 0, copiedValues: 0 });
        }
      });
    }
  }
}

// Recorded with GNU Bash 5.2 and LC_ALL=C.
for (const [name, source, stdout] of [
  ["repeated indices and concatenation", "declare -a a=([0]=MiXeD [9]=UnChAnGeD); declare -u a; a+=([0]+=tail [0]+=more [18]=first [18]+=last next [0]=reset [0]+=end); printf \"%s|\" \"${!a[@]}\" \"${a[@]}\"", "0|9|18|19|RESETEND|UnChAnGeD|FIRSTLAST|NEXT|"],
  ["empty fields and self expansion", "set -- \"\" MiX \"\" TaIl \"\"; declare -al a=([0]=OLD [9]=KEEP); a+=(\"$@\" \"${a[@]}\"); printf \"%s|\" \"${!a[@]}\" \"${a[@]}\"", "0|9|10|11|12|13|14|15|16|old|keep||mix||tail||old|keep|"],
  ["value side effects before cursor selection", "declare -au a=([0]=old [9]=keep); a+=(\"${a[18]:=side}\" \"${a[@]}\"); printf \"%s|\" \"${!a[@]}\" \"${a[@]}\"", "0|9|18|19|20|21|22|OLD|KEEP|SIDE|SIDE|OLD|KEEP|SIDE|"],
  ["dynamic indices observe preceding writes", "declare -al a=([0]=OLD [9]=KEEP); i=18; a+=([i++]=NEXT [i-1]+=TAIL [-1]+=END after); printf \"%s|\" \"$i\" \"${!a[@]}\" \"${a[@]}\"", "19|0|9|18|19|old|keep|nexttailend|after|"],
  ["no positional arguments", "set --; declare -au a=([0]=old [9]=keep); a+=(\"$@\"); printf \"%s|\" \"${!a[@]}\" \"${a[@]}\"", "0|9|OLD|KEEP|"],
  ["large constant indices", "declare -au a=([0]=old); a+=([9007199254740993]=wide [9007199254740993]+=tail next); printf \"%s|\" \"${!a[@]}\" \"${a[@]}\"", "0|9007199254740993|9007199254740994|OLD|WIDETAIL|NEXT|"],

] as const) test(`case compound append preserves ${name}`, async t => {
  const { shell } = setup({ env: { LC_ALL: "C" } });
  shell.register(createPrintfCommand());
  t.after(() => shell.dispose());
  const result = await shell.exec(source);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, stdout);
});

for (const attribute of ["u", "l"]) {
  for (const target of ["a", "ref"]) {
    test(`case -${attribute} compound ${target} appends isolate snapshots and subshells`, async t => {
      const { shell } = setup();
      const session = shell.createSession();
      t.after(async () => { await session.dispose(); await shell.dispose(); });
      assert.equal((await session.exec(`declare -a${attribute} a=([0]=old [9]=kept); declare -n ref=a; set -- "" MiX ""`)).exitCode, 0);
      const saved = session.state;
      const savedJSON = JSON.stringify(saved);
      const read = 'args "${!a[@]}" "${a[@]}"';
      const convert = (value: string) => attribute === "u" ? value.toUpperCase() : value.toLowerCase();
      const original = JSON.stringify(["0", "9", convert("old"), convert("kept")]);
      const changed = JSON.stringify(["0", "9", "10", "11", "12", "13", "14", "18", convert("oldtailend"), convert("kept"), "", convert("mix"), "", convert("old"), convert("kept"), convert("next")]);
      const append = `${target}+=("$@" "\${a[@]}" [0]+=tail [0]+=end [18]=next)`;
      const fork = await session.exec(`(${append}; ${read}); ${read}`);
      assert.equal(fork.exitCode, 0, fork.stderr);
      assert.equal(fork.stderr, "");
      assert.equal(fork.stdout, changed + original);
      const parent = await session.exec(`${append}; ${read}`);
      assert.equal(parent.exitCode, 0, parent.stderr);
      assert.equal(parent.stderr, "");
      assert.equal(parent.stdout, changed);
      for (const state of [saved, JSON.parse(savedJSON)]) {
        const branch = await shell.exec(`${read}; ${append}; ${read}`, { state });
        assert.equal(branch.exitCode, 0, branch.stderr);
        assert.equal(branch.stderr, "");
        assert.equal(branch.stdout, original + changed);
      }
      assert.equal(JSON.stringify(saved), savedJSON);
      assert.equal((await session.exec(read)).stdout, changed);
    });
  }

  test(`case -${attribute} compound copies a genuinely shared binding once`, async t => {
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
      assert.equal(saved.values.size, 2);
      assert.equal(saved.maximum, 9);
      assert.equal(saved.get(0), attribute === "u" ? "OLD" : "old");
      assert.equal(saved.get(9), attribute === "u" ? "KEPT" : "kept");
      return { exitCode: 0 };
    } });
    try {
      const result = await shell.exec(`declare -a${attribute} a=([0]=old [9]=kept); a+=(tail [0]+=end [0]+=more); a+=([18]=next); inspect; say "\${a[@]}"`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, attribute === "u" ? "OLDENDMORE KEPT TAIL NEXT\n" : "oldendmore kept tail next\n");
      assert.equal(copies, 1);
    } finally { await saved?.release(); await shell.dispose(); }
  });

  test(`case -${attribute} compound allocation failure discards all staged writes`, async t => {
    const { shell } = setup();
    const session = shell.createSession();
    t.after(async () => { await session.dispose(); await shell.dispose(); });
    assert.equal((await session.exec(`declare -a${attribute} a=([0]=old [9]=kept)`)).exitCode, 0);
    let refused = false;
    const prepare = StateMonitor.prototype.prepareTypedPublication;
    t.mock.method(StateMonitor.prototype, "prepareTypedPublication", async function(this: StateMonitor, ...args: Parameters<typeof prepare>) {
      const result = await prepare.apply(this, args);
      const current = this.store?.get("a");
      if (args[0] === "a" && current) {
        let slots = 0;
        const reserve = current.owner.reserve;
        t.mock.method(current.owner, "reserve", function(this: IndexedBinding["owner"], ...requests: Parameters<typeof reserve>) {
          if (!refused && requests[0]?.slots === 1 && requests[0]?.metadata === 32 && ++slots === 4) {
            refused = true;
            throw new ArrayFailure("allocation refused");
          }
          return reserve.apply(this, requests);
        });
      }
      return result;
    });
    const failed = await session.exec('a+=([0]+=tail [0]+=end [18]=next [18]+=last)');
    assert.equal(refused, true);
    assert.equal(failed.exitCode, 1);
    assert.match(failed.stderr, /allocation refused/u);
    assert.equal((await session.exec('args "${!a[@]}" "${a[@]}"')).stdout, attribute === "u" ? '["0","9","OLD","KEPT"]' : '["0","9","old","kept"]');
  });

  for (const [name, assignment, error] of [
    ["expansion", 'a+=(next "${missing:?expansion failed}")', /expansion failed/u],
    ["overflow", 'a+=([9223372036854775807]=last overflow)', /index outside/u],
    ["readonly", 'readonly a; a+=(next)', /readonly/u],
  ] as const) test(`case -${attribute} compound ${name} failure preserves the array`, async t => {
    const { shell } = setup();
    const session = shell.createSession();
    t.after(async () => { await session.dispose(); await shell.dispose(); });
    assert.equal((await session.exec(`declare -a${attribute} a=([0]=old [9]=kept)`)).exitCode, 0);
    const failed = await session.exec(assignment);
    assert.notEqual(failed.exitCode, 0);
    assert.match(failed.stderr, error);
    assert.equal((await session.exec('args "${!a[@]}" "${a[@]}"')).stdout, attribute === "u" ? '["0","9","OLD","KEPT"]' : '["0","9","old","kept"]');
  });
}

// GNU Bash 5.2 outputs include Unicode and invalid UTF-8 bytes.
for (const [attribute, locale, hex] of [
  ["u", "C", "415ac3a9c389ff4259c3a9c389fe7c4b4550547c4358c3a9c389ff"],
  ["u", "C.UTF-8", "415ac389c389ff4259c389c389fe7c4b4550547c4358c389c389ff"],
  ["l", "C", "617ac3a9c389ff6279c3a9c389fe7c6b6570747c6378c3a9c389ff"],
  ["l", "C.UTF-8", "617ac3a9c3a9ff6279c3a9c3a9fe7c6b6570747c6378c3a9c3a9ff"],
] as const) test(`case -${attribute} compound bytes in ${locale}`, async t => {
  const { shell } = setup({ env: { LC_ALL: locale } });
  shell.register(createPrintfCommand());
  t.after(() => shell.dispose());
  const result = await shell.exec(`declare -a${attribute} a=([0]=old [9]=KePt); a+=([0]=$'aZéÉ\\xff' [0]+=$'bYéÉ\\xfe' $'cXéÉ\\xff'); printf '%s|%s|%s' "\${a[0]}" "\${a[9]}" "\${a[1]}"`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), hex);
});
