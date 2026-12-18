import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

for (const count of [32, 256]) {
  test(`child environments do not repeatedly scan ${count} unexported locals`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const iterator = Map.prototype[Symbol.iterator];
    let scans = 0;
    Map.prototype[Symbol.iterator] = function (this: Map<unknown, unknown>) {
      if (typeof this.get("unused0") === "object" && this.has(`unused${count - 1}`)) scans++;
      return iterator.call(this);
    };
    try {
      const locals = Array.from({ length: count }, (_, index) => `unused${index}=ok`).join(" ");
      const result = await shell.exec(`declare -i marker=1; export tag=result
        f() {
          local ${locals}
          for i in {1..16}; do bash -c '[[ $tag = result && ! -v unused0 ]]' || return 1; done
        }
        f`);
      assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["", "", 0]);
      // Frame restoration may enumerate locals; child launches must not.
      assert.ok(scans <= 3, `saved local frame scanned ${scans} times`);
    } finally { Map.prototype[Symbol.iterator] = iterator; }
  });
}

test("child environments follow nested export changes and restore locals on return", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec(`export value=global
    inner() {
      local +x value=inner
      bash -c 'envget value'; say :
      export value=changed
      bash -c 'envget value'; say :
      export -n value
      bash -c 'envget value'; say :
      return 7
    }
    outer() {
      local -x value=outer
      inner
      say "$?"
      bash -c 'envget value'; say :
      local +x value
      bash -c 'envget value'; say :
    }
    outer
    bash -c 'envget value'`);
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["outer:\nchanged:\nouter:\n7\nouter:\nglobal:\nglobal", "", 0]);
});

test("shadowed global export changes survive subshells and frame replacement", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec(`value=global
    f() {
      local +x value=local
      bash -c 'envget value'; say :
      declare -gx value=exported
      bash -c 'envget value'; say :
      (declare -gx value=subshell; bash -c 'envget value'); say :
      bash -c 'envget value'; say :
      declare -g +x value=hidden
      bash -c 'envget value'; say :
    }
    f
    say "$value"
    bash -c 'envget value'`);
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["<unset>:\nexported:\nsubshell:\nexported:\n<unset>:\nhidden\n<unset>", "", 0]);
});


test("removing and redeclaring a caller local updates its saved export", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec(`export value=global
    remove() { unset value; }
    f() {
      local +x value=local
      bash -c 'envget value'; say :
      remove
      export -n value
      bash -c 'envget value'; say :
      export value=updated
      local +x value=again
      bash -c 'envget value'; say :
    }
    f
    bash -c 'envget value'`);
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["global:\n<unset>:\nupdated:\nupdated", "", 0]);
});
