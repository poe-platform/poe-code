import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { Shell, CommandRegistry, createMemoryFuseFileSystem, agentCommands, createAgentCommands, bcCommands, spongeCommands, fdCommands, lessCommands } from "../../src/index.js";

test("xxd and od hex/byte inspection and roundtrip reversal", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  await mkdirFusePath(fs, "/work", { recursive: true });
  try {
    const r1 = await shell.exec(`
printf 'Hello, World!' | xxd -p
printf '48656c6c6f2c20576f726c6421' | xxd -r -p
printf '\\n'
printf 'ABCD' | od -An -t x1 | tr -s ' '
`);
    assert.equal(r1.stderr, "");
    assert.equal(r1.exitCode, 0);
    assert.equal(r1.stdout, "48656c6c6f2c20576f726c6421\nHello, World!\n 41 42 43 44\n");
  } finally {
    await shell.dispose();
  }
});

test("bc arbitrary-precision arithmetic, -l mathlib, base conversion, loops, and user functions", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands({ muscleMemory: true }));
  await mkdirFusePath(fs, "/work", { recursive: true });
  try {
    const r1 = await shell.exec(`
echo "2 + 3 * 4" | bc
echo "scale=4; 22 / 7" | bc
echo "scale=6; sqrt(2)" | bc
echo "obase=16; 255" | bc
echo "ibase=16; FF" | bc
echo "define fact(n) { if (n <= 1) return 1; return n * fact(n - 1); } fact(10)" | bc
echo "s=0; for (i=1; i<=100; i++) s += i; s" | bc
`);
    assert.equal(r1.stderr, "");
    assert.equal(r1.exitCode, 0);
    assert.equal(
      r1.stdout,
      "14\n3.1428\n1.414213\nFF\n255\n3628800\n5050\n"
    );

    const mathRes = await shell.exec(`echo "4 * a(1)" | bc -l`);
    assert.equal(mathRes.stderr, "");
    assert.equal(mathRes.exitCode, 0);
    assert.match(mathRes.stdout.trim(), /^3\.141592653589/u);
  } finally {
    await shell.dispose();
  }
});

for (const prefix of ["", "set -e; "]) {
  test(`bc syntax errors preserve pipeline status and following results with ${prefix || "default options"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work", { recursive: true });
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
    try {
      const result = await shell.exec(prefix + String.raw`printf '1+\n2+2\n3+3\n' | bc; echo "st=$?"; printf '1 +* 2\n3\n' | bc; echo "st=$?"`);
      assert.equal(result.stdout, "4\n6\nst=0\n3\nst=0\n");
      assert.equal(result.stderr, "(standard_in) 2: syntax error\n(standard_in) 1: syntax error\n");
      assert.equal(result.exitCode, 0);
    } finally {
      await shell.dispose();
    }
  });
}

test("sponge soaks all stdin before modifying target file in-place and supports -a", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands({ muscleMemory: true }));
  await mkdirFusePath(fs, "/work", { recursive: true });
  await writeFuseFile(fs, "/work/data.txt", Buffer.from("gamma\nalpha\nbeta\nalpha\n"));
  try {
    const res = await shell.exec(`
sort data.txt | uniq | sponge data.txt
cat data.txt
printf 'delta\\n' | sponge -a data.txt
cat data.txt
`);
    assert.equal(res.stderr, "");
    assert.equal(res.exitCode, 0);
    assert.equal(
      res.stdout,
      "alpha\nbeta\ngamma\nalpha\nbeta\ngamma\ndelta\n"
    );
  } finally {
    await shell.dispose();
  }
});

for (const setup of ["unset POSIXLY_CORRECT", "export POSIXLY_CORRECT=1", "export POSIXLY_CORRECT=", "unset POSIXLY_CORRECT; POSIXLY_CORRECT=1"]) {
  test(`sponge respects exported POSIX option ordering: ${setup}`, async context => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs: fs, cwd: "/" }).use(agentCommands());
    context.after(() => shell.dispose());
    for (const invocation of ["sponge f -a", "sponge -a f", "POSIXLY_CORRECT=1 sponge f -a", ...(setup.startsWith("export") ? ["sponge f -h"] : [])]) {
      const expected = invocation === "sponge -a f" || (invocation === "sponge f -a" && !setup.startsWith("export")) ? "OLDx" : "x";
      for (const command of [`printf x | ${invocation}`, `${invocation} < input`]) {
        for (const body of [command, `out=$(${command})`, `for ((i=0;i<2;i++)); do printf OLD > f; out=$(${command}); done`]) {
          await writeFuseFile(fs, "/input", new TextEncoder().encode("x"));
          const result = await shell.exec(`${setup}; printf OLD > f; ${body}`);
          assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""], body);
          assert.deepEqual(await readFuseFile(fs, "/f"), new TextEncoder().encode(expected), body);
        }
      }
    }
  });
}

test("fd finds files with regex/glob, extensions (-e), types (-t), hidden (-H), excludes (-E), and exec (-x/-X)", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands({ muscleMemory: true }));
  await mkdirFusePath(fs, "/work/src/components", { recursive: true });
  await mkdirFusePath(fs, "/work/src/utils", { recursive: true });
  await mkdirFusePath(fs, "/work/.git", { recursive: true });
  await writeFuseFile(fs, "/work/src/components/Button.tsx", Buffer.from("export const Button = 1;"));
  await writeFuseFile(fs, "/work/src/components/Button.test.tsx", Buffer.from("test"));
  await writeFuseFile(fs, "/work/src/utils/math.ts", Buffer.from("export const add = 1;"));
  await writeFuseFile(fs, "/work/.env", Buffer.from("SECRET=1"));
  await writeFuseFile(fs, "/work/.git/config", Buffer.from("git"));
  try {
    const r1 = await shell.exec(`
fd -e ts -e tsx -E '*.test.tsx'
printf -- '---\\n'
fd -H '^\\.env$'
printf -- '---\\n'
fd -t d
printf -- '---\\n'
fd -e ts -x printf 'stem:%s\\n' '{/.}'
`);
    assert.equal(r1.stderr, "");
    assert.equal(r1.exitCode, 0);
    assert.equal(
      r1.stdout,
      "src/components/Button.tsx\nsrc/utils/math.ts\n---\n.env\n---\nsrc/\nsrc/components/\nsrc/utils/\n---\nstem:math\n"
    );
  } finally {
    await shell.dispose();
  }
});

test("less and more act as non-interactive pass-throughs with -N, -s, and +pattern support", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands({ muscleMemory: true }));
  await mkdirFusePath(fs, "/work", { recursive: true });
  await writeFuseFile(fs, "/work/log.txt", Buffer.from("line1\n\n\nline2\nline3\n"));
  try {
    const res = await shell.exec(`
printf 'hello from pipeline\\n' | less -R -F -X
less -s log.txt
less -N +/line2 log.txt
more -d log.txt | wc -l | tr -d ' '
`);
    assert.equal(res.stderr, "");
    assert.equal(res.exitCode, 0);
    assert.equal(
      res.stdout,
      "hello from pipeline\nline1\n\nline2\nline3\n     4  line2\n     5  line3\n5\n"
    );
  } finally {
    await shell.dispose();
  }
});

test("muscleMemoryCommands plugin and agentCommands({ muscleMemory: true }) register explicitly", async () => {
  const explicit = createAgentCommands({ muscleMemory: true }).map(c => c.name);
  for (const name of ["bc", "sponge", "fd", "less", "more"]) {
    assert.ok(explicit.includes(name), `expected ${name} in createAgentCommands({ muscleMemory: true })`);
  }
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(bcCommands()).use(spongeCommands()).use(fdCommands()).use(lessCommands());
  try {
    const res = await shell.exec(`bc <<< "6 * 7"`);
    assert.equal(res.stdout, "42\n");
  } finally {
    await shell.dispose();
  }
});

for (const muscleMemory of [undefined, false, true]) for (const route of ["factory", "plugin"] as const) {
  test(`agent ${route} selects one command implementation with muscleMemory=${muscleMemory}`, async () => {
    const options = muscleMemory === undefined ? {} : { muscleMemory };
    const shell = new Shell({ fs: (createMemoryFuseFileSystem()), commands: new CommandRegistry(route === "factory" ? createAgentCommands(options) : []) });
    try {
      if (route === "plugin") shell.use(agentCommands(options));
      await shell.exec("");
      for (const name of ["shuf", "numfmt"]) {
        assert.equal(shell.commands.list().filter(command => command.name === name).length, 1);
      }
      assert.equal(shell.commands.list().filter(command => command.name === "yes").length, muscleMemory === false ? 0 : 1);
      const version = "shuf (virtual-bash, GNU coreutils 9.7 profile)\n";
      for (const script of ["shuf --version", "env shuf --version"]) {
        const result = await shell.exec(script);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, version, ""]);
      }
      const formatted = await shell.exec("printf '1000 2000' | xargs numfmt --to=si");
      assert.deepEqual([formatted.exitCode, formatted.stdout, formatted.stderr], [0, "1.0k\n2.0k\n", ""]);
    } finally { await shell.dispose(); }
  });
}

for (const name of ["shuf", "numfmt"]) {
  test(`explicit agent composition preserves ${name} collision atomicity and replacement`, async () => {
    const original = { name, execute: async () => ({ exitCode: 42 }) };
    const shell = new Shell({ fs: (createMemoryFuseFileSystem()), commands: new CommandRegistry([original]) });
    try {
      const before = shell.commands.list();
      assert.throws(() => agentCommands({ muscleMemory: true }).setup({
        commands: shell.commands,
        use() { throw new Error("Unexpected middleware installation"); },
        registerFileSystem() { throw new Error("Unexpected filesystem installation"); },
      }), { message: `Command already registered: ${name}` });
      assert.deepEqual(shell.commands.list(), before);
      shell.use(agentCommands({ muscleMemory: true, replace: true }));
      const result = await shell.exec("shuf --version");
      assert.equal(shell.commands.list().filter(command => command.name === name).length, 1);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "shuf (virtual-bash, GNU coreutils 9.7 profile)\n", ""]);
      const formatted = await shell.exec("numfmt --to=si 1000");
      assert.deepEqual([formatted.exitCode, formatted.stdout, formatted.stderr], [0, "1.0k\n", ""]);
    } finally { await shell.dispose(); }
  });
}

test("fd -q, -S, -C, --strip-cwd-prefix, --and, and bc -e / less -p parity", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/pkg/sub", { recursive: true });
  await writeFuseFile(fs, "/work/pkg/small.ts", new TextEncoder().encode("const x = 1;\n"));
  await writeFuseFile(fs, "/work/pkg/large.ts", new TextEncoder().encode("x".repeat(500) + "\n"));
  await writeFuseFile(fs, "/work/pkg/sub/match_target.ts", new TextEncoder().encode("alpha\nbeta_marker\ngamma\n"));

  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands({ muscleMemory: true }));

  // fd -q / --has-results
  const qHit = await shell.exec("fd -q large");
  assert.equal(qHit.exitCode, 0);
  assert.equal(qHit.stdout, "");
  const qMiss = await shell.exec("fd -q nonexistent_xyz");
  assert.equal(qMiss.exitCode, 1);

  // fd -S size filtering + -C base directory + --strip-cwd-prefix + --and
  const sizeRes = await shell.exec("fd -C /work/pkg --strip-cwd-prefix -S +100b --and large .");
  assert.equal(sizeRes.exitCode, 0);
  assert.equal(sizeRes.stdout.trim(), "large.ts");

  // bc -e / --expression
  const bcRes = await shell.exec("bc -l -e 'scale=3; 22/7' -e '2^10'");
  assert.equal(bcRes.exitCode, 0);
  assert.deepEqual(bcRes.stdout.trim().split("\n"), ["3.142", "1024"]);

  // less -RFX -p pattern
  const lessRes = await shell.exec("less -RFX -p beta_marker /work/pkg/sub/match_target.ts");
  assert.equal(lessRes.exitCode, 0);
  assert.equal(lessRes.stdout, "beta_marker\ngamma\n");
});

for (const [family, options] of [
  ["bc", { maxInputBytes: -1 }],
  ["sponge", { maxBufferedBytes: -1 }],
  ["fd", { maxEntries: -1 }],
  ["less", { maxInputBytes: -1 }],
] as const) {
  test(`optional ${family} limits are validated only when the family is enabled`, () => {
    for (const enabled of [{}, { muscleMemory: true }]) {
      assert.throws(() => createAgentCommands({ ...enabled, [family]: options }), Error);
    }
    assert.doesNotThrow(() => createAgentCommands({ muscleMemory: false, [family]: options }));
  });
}
