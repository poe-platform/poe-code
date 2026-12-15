import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell, agentCommands, createMemoryFuseFileSystem } from "../../src/index.js";

for (const [name, definition, stdout] of [
  ["next command", 'f(){ read x <<EOF\nabc\nEOF\necho "$x"; }', "abc\n"],
  ["pipeline", "f(){ cat <<EOF | cat\nabc\nEOF\necho after; }", "abc\nafter\n"],
  ["multiple redirects", "f(){ cat <<FIRST <<SECOND\nignored\nFIRST\nchosen\nSECOND\necho after; }", "chosen\nafter\n"],
  ["multiple piped heredocs", "f(){ : <<FIRST | cat <<SECOND\nignored\nFIRST\nchosen\nSECOND\necho after; }", "chosen\nafter\n"],
  ["and-or list", "f(){ read x <<EOF && echo \"$x\"\nabc\nEOF\necho after; }", "abc\nafter\n"],
  ["quoted and tab-stripped bodies", "f(){ cat <<-'EOF'\n\t$HOME\n\tEOF\necho after; }", "$HOME\nafter\n"],
  ["pipeline into a group", "f(){ cat <<EOF | { cat; }\nabc\nEOF\necho after; }", "abc\nafter\n"],
  ["condition", 'f(){ if read x <<EOF\nabc\nEOF\nthen echo "$x"; fi; }', "abc\n"],
  ["loop", 'f(){ for x in once; do cat <<EOF\n$x\nEOF\ndone; }', "once\n"],
  ["subshell", "f(){ (cat <<EOF\nabc\nEOF\n); echo after; }", "abc\nafter\n"],
  ["case", "f(){ case yes in yes) cat <<EOF\nabc\nEOF\n;; esac; }", "abc\n"],
  ["compound redirect", "f(){ { cat; } <<EOF\nabc\nEOF\necho after; }", "abc\nafter\n"],
] as const) {
  test(`JSON sessions retain function heredocs: ${name}`, async () => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { HOME: "/", LC_ALL: "C" } }).use(agentCommands());
    const session = shell.createSession();
    try {
      const control = await shell.exec(`${definition}; f`);
      assert.deepEqual([control.stdout, control.stderr, control.exitCode], [stdout, "", 0]);
      const defined = await session.exec(definition);
      assert.deepEqual([defined.stdout, defined.stderr, defined.exitCode], ["", "", 0]);

      session.state = JSON.parse(JSON.stringify(session.state));
      const restored = await session.exec("f");
      assert.deepEqual([restored.stdout, restored.stderr, restored.exitCode], [stdout, "", 0]);
      const independent = await shell.exec("f");
      assert.deepEqual([independent.stdout, independent.exitCode], ["", 127]);
    } finally {
      await session.dispose();
      await shell.dispose();
    }
  });
}
