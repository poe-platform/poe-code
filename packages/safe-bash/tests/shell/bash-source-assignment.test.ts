import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

for (const middleware of [false, true]) {
  // Recorded with Bash 5.2, LC_ALL=C, sourcing the same input through /dev/stdin.
  for (const local of [false, true]) {
    test(`BASH_SOURCE declaration retains active frames, local=${local}, middleware=${middleware}`, async t => {
      const { shell } = setup({ cwd: "/", env: { LC_ALL: "C" } });
      for (const command of basicCommands()) shell.register(command);
      t.after(() => shell.dispose());
      if (middleware) shell.use((_context, next) => next());
      const inspect = 'echo "$?:<$BASH_SOURCE>:<${BASH_SOURCE[*]}>:${#BASH_SOURCE[@]}:${!BASH_SOURCE[@]}"';
      const declaration = `declare -a BASH_SOURCE; ${inspect}; ${inspect}`;
      const result = await shell.exec(`source /dev/stdin; ${inspect}`, {
        stdin: local ? `declare -a BASH_SOURCE; f() { ${declaration}; }; f; ${inspect}` : declaration,
      });
      assert.equal(result.stdout, local
        ? "1:</dev/stdin>:</dev/stdin /dev/stdin>:2:0 1\n0:</dev/stdin>:</dev/stdin /dev/stdin>:2:0 1\n0:</dev/stdin>:</dev/stdin>:1:0\n0:<>:<>:0:\n"
        : "0:</dev/stdin>:</dev/stdin>:1:0\n0:</dev/stdin>:</dev/stdin>:1:0\n0:<>:<>:0:\n");
      assert.equal(result.stderr, local ? "/dev/stdin: line 1: declare: BASH_SOURCE: variable may not be assigned value\n" : "");
      assert.equal(result.exitCode, 0);
    });
  }

  for (const [assignment, status] of [
    ["BASH_SOURCE[0]=libB/run", 0],
    ['read "BASH_SOURCE[0]" <<<libB/run', 1],
    ["declare -n target=BASH_SOURCE; target[0]=libB/run", 0],
  ] as const) {
    test(`source path survives ${assignment}, middleware=${middleware}`, async t => {
      const { shell, fs } = setup({ cwd: "/work" });
      for (const command of basicCommands()) shell.register(command);
      t.after(() => shell.dispose());
      if (middleware) shell.use((_context, next) => next());
      for (const [directory, marker] of [["libA", "first"], ["libB", "second"]]) {
        await mkdirFusePath(fs, `/work/${directory}`, { recursive: true });
        await writeFuseFile(fs, `/work/${directory}/marker`, new TextEncoder().encode(marker));
      }
      await writeFuseFile(fs, "/work/libA/run", new TextEncoder().encode(`
        for i in 1 2; do
          ${assignment}
          echo "$?:$(<"\${BASH_SOURCE[0]%/*}/marker")"
          echo "$BASH_SOURCE:\${BASH_SOURCE[*]}:\${BASH_SOURCE[-1]}:\${!BASH_SOURCE[@]}:\${#BASH_SOURCE[@]}"
        done
        f() { echo "\${BASH_SOURCE[*]}"; }
        f
      `));
      const result = await shell.exec('source libA/run; echo "after:${BASH_SOURCE[*]}"');
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, `${status}:first\nlibA/run:libA/run:libA/run:0:1\n`.repeat(2) + "libA/run libA/run\nafter:\n");
    });
  }
}

test("ignored BASH_SOURCE writes still expand values and subscripts", async t => {
  const { shell } = setup();
  for (const command of basicCommands()) shell.register(command);
  t.after(() => shell.dispose());
  const result = await shell.exec("source /dev/stdin", { stdin: `
    i=0
    BASH_SOURCE[i++]=\${value:=expanded}
    echo "$?:$i:$value:\${BASH_SOURCE[*]}"
    read 'BASH_SOURCE[i++]' next <<< 'ignored remaining'
    echo "$?:$i:\${next-unset}:\${BASH_SOURCE[*]}"
  ` });
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "0:1:expanded:/dev/stdin\n1:2:unset:/dev/stdin\n");
});

for (const operator of ["=", "+="]) {
  test(`BASH_SOURCE${operator}(...) fails with status 1`, async t => {
    const { shell } = setup();
    for (const command of basicCommands()) shell.register(command);
    t.after(() => shell.dispose());
    const result = await shell.exec("source /dev/stdin", { stdin: `BASH_SOURCE${operator}(libB/run); echo skipped` });
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    assert.equal(result.exitCode, 1);
    const resumed = await shell.exec("source /dev/stdin", { stdin: `BASH_SOURCE${operator}(libB/run); echo skipped\necho "$?:\${BASH_SOURCE[*]}"` });
    assert.equal(resumed.stderr, "");
    assert.equal(resumed.exitCode, 0);
    assert.equal(resumed.stdout, "1:/dev/stdin\n");
  });
}
