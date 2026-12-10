import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { splitCommands } from "safe-bash-command-split";

for (const [script, expected] of [
  ["seq 10 | split -l 5 --filter='wc -l'", "5\n5\n"],
  ["seq 4 | split -l 2 --filter='cat > $FILE.txt' - part_; ls", "part_aa.txt\npart_ab.txt\n"],
  ["seq 4 | split -l 2 --filter='echo $FILE'; ls", "xaa\nxab\n"],
  ["seq 4 | split -n 2 --filter='cat'", "1\n2\n3\n4\n"],
  ["seq 4 > input; split -l 2 --filter='cat' input; ls", "1\n2\n3\n4\ninput\n"],
  ["seq 4 | split -l 2 --filter='gzip > $FILE.gz'; gzip -dc xaa.gz xab.gz", "1\n2\n3\n4\n"],
  ["seq 4 | split -b 4 --filter 'cat'", "1\n2\n3\n4\n"],
] as const) {
  test(`split filter: ${script}`, async () => {
    const core = "../../src/core.js";
    const { Shell, agentCommands } = await import(core);
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
    try {
      const result = await shell.exec(script);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, expected);
      if (script.includes("$FILE.txt")) {
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/part_aa.txt")), "1\n2\n");
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/part_ab.txt")), "3\n4\n");
      }
    } finally {
      await shell.dispose();
    }
  });
}



test("split stops after a failed filter and preserves the parent FILE", async () => {
  const core = "../../src/core.js";
  const { Shell, agentCommands } = await import(core);
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), cwd: "/" }).use(agentCommands());
  try {
    const result = await shell.exec("FILE=parent; seq 4 | split -l 2 --filter='echo $FILE; exit 7'; status=$?; echo $FILE; exit $status");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "xaa\nparent\n");
    assert.equal(result.stderr, "split: filter exited with status 7\n");
  } finally {
    await shell.dispose();
  }
});

test("shell capture preserves the BOM bytes in selected split chunks", async () => {
  const shellSource = "../../src/shell/index.js";
  const commandsSource = "../../src/commands/index.js";
  const { Shell } = await import(shellSource);
  const { standardCommands } = await import(commandsSource);
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs, cwd: "/" }).use(standardCommands()).use(splitCommands());
  try {
    for (const prefix of ["\uFEFF", ""]) {
      await writeFuseFile(fs, "/input", new TextEncoder().encode(`${prefix}ABC\nD`));
      for (const [mode, selected] of [["1/1", "ABC\nD"], ["l/1/2", "ABC\n"], ["r/1/2", "ABC\n"]] as const) {
        const command = `split -n${mode} /input`;
        const direct = await shell.exec(command);
        assert.equal(direct.exitCode, 0, direct.stderr);
        assert.deepEqual(direct.stdoutBytes, new TextEncoder().encode(`${prefix}${selected}`));
        const captured = await shell.exec(`v=$(${command}); printf '%s' "$v"`);
        assert.equal(captured.exitCode, 0, captured.stderr);
        assert.deepEqual(captured.stdoutBytes, new TextEncoder().encode(`${prefix}${selected.trimEnd()}`));
      }
    }
  } finally {
    await shell.dispose();
  }
});
