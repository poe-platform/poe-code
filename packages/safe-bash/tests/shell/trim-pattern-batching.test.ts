import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

for (const target of ["arguments", "assignment", "positionals"]) {
  for (const quoted of [false, true]) {
    test(`literal trim prepares once for ${target}, quoted=${quoted}`, async context => {
      const pattern = "x".repeat(1023) + "é";
      const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { p: pattern, LC_ALL: "C.UTF-8" } });
      context.after(() => shell.dispose());
      const observed: string[][] = [];
      shell.register({ name: "observe", execute(command) { observed.push([...command.args]); return { exitCode: 0 }; } });
      const charCodeAt = String.prototype.charCodeAt;
      let validations = 0;
      context.mock.method(String.prototype, "charCodeAt", function(this: string, index: number) {
        if (index === 0 && this.length === pattern.length && String(this) === pattern) validations++;
        return charCodeAt.call(this, index);
      });
      const visits: number[] = [];
      for (const count of [1, 32]) {
        validations = 0;
        const expansion = '${' + (target === "positionals" ? "@" : "a[@]") + (quoted ? '#"$p"}' : '#$p}');
        const result = await shell.exec(`a=(item{1..${count}}); set -- "\${a[@]}"; ` + (target === "assignment"
          ? `b=("${expansion}"); observe "\${b[@]}"`
          : `observe "${expansion}"`));
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(observed.at(-1), Array.from({ length: count }, (_, i) => `item${i + 1}`));
        visits.push(validations);
      }
      assert.ok(visits[0]! > 0, "instrumentation must observe pattern validation");
      assert.equal(visits[1], visits[0], `pattern scans grew with member count: ${visits}`);
    });
  }
}

for (const [pattern, quoted, expected] of [
  ["é*?[]@(x)", true, [["", "tail", "", "é*?[]@(x)é*?[]@(x)", "other", "ff"], ["", "tail", "", "é*?[]@(x)é*?[]@(x)", "other", "ff"], ["", "é*?[]@(x)tail", "", "é*?[]@(x)é*?[]@(x)", "other", "é*?[]@(x)ff"], ["", "é*?[]@(x)tail", "", "é*?[]@(x)é*?[]@(x)", "other", "é*?[]@(x)ff"]]],
  ["é", false, [["", "tail", "", "éé", "other", "ff"], ["", "tail", "", "éé", "other", "ff"], ["", "étail", "", "éé", "other", "éff"], ["", "étail", "", "éé", "other", "éff"]]],
  ["é*", false, [["", "tail", "", "éé", "other", "ff"], ["", "", "", "", "other", ""], ["", "", "", "éé", "other", ""], ["", "", "", "", "other", ""]]],
  ["*é", false, [["", "tail", "", "éé", "other", "ff"], ["", "tail", "", "", "other", "ff"], ["", "étail", "", "éé", "other", "éff"], ["", "étail", "", "", "other", "éff"]]],
] as const) test(`trim batching preserves empty, matching and mixed-byte fields: ${pattern}, quoted=${quoted}`, async context => {
  const literal = quoted ? pattern : "é";
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { p: pattern, LC_ALL: "C.UTF-8" } });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.commands.register(command);
  for (const [index, operator] of ["#", "##", "%", "%%"].entries()) {
    const expansion = '${a[@]' + operator + (quoted ? '"$p"}' : '$p}');
    const result = await shell.exec(`shopt -s extglob; a=('' '${literal}tail' '${literal}' '${literal}${literal}${literal}' other $'${literal}\\xff'); b=("${expansion}"); printf '<%s>' "\${b[@]}"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const bytes = expected[index]!.map(value => Buffer.concat([
      Buffer.from("<"),
      value.endsWith("ff") ? Buffer.concat([Buffer.from(value.slice(0, -2)), Buffer.from([255])]) : Buffer.from(value),
      Buffer.from(">"),
    ]));
    assert.deepEqual(Buffer.from(result.stdoutBytes), Buffer.concat(bytes));
  }
});
