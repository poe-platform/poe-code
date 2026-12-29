import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";

// Exact YAML and read-back metadata recorded with Mike yq 4.53.3 and 4.54.3.
const roots = [
  { input: "{a: one, b: two}", flow: true },
  { input: "[one, two]", flow: true },
  { input: "{}", flow: true },
  { input: "[]", flow: true },
  { input: "a: one\nb: two", flow: false },
  { input: "- one\n- two", flow: false },
];
const edits = [
  { expression: '. foot_comment = "changed"', foot: "changed", line: "", suffix: "# changed\n" },
  { expression: '. foot_comment = "first\\nsecond"', foot: "first\nsecond", line: "", suffix: "# first\n# second\n" },
  { expression: '. line_comment = "inline"', foot: "", line: "inline", suffix: "" },
  { expression: '. line_comment = "inline" | . foot_comment = "footer"', foot: "footer", line: "inline", suffix: "# footer\n" },
];

for (const root of roots) for (const edit of edits) {
  test(`yq flow footer: ${edit.expression} on ${JSON.stringify(root.input)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const command = createYqCommand();
    const execute = async (input: string, args: string[]) => {
      let stdout = "", stderr = "", live = 0;
      const result = await command.execute({
        command: "yq", ...createCommandArguments([...args, "-"]),
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: toByteSource(input),
        memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual([result.exitCode, stderr, live], [0, "", 0]);
      return stdout;
    };
    try {
      const input = `${root.input}\n`;
      assert.equal(await execute(input, ["-o=json", "-I=0", `${edit.expression} | [foot_comment,line_comment]`]),
        `${JSON.stringify([edit.foot, edit.line])}\n`);
      const expected = `${root.input}${root.flow && edit.line ? " # inline" : ""}\n${edit.suffix}`;
      const output = await execute(input, [edit.expression]);
      assert.equal(output, expected);
      const metadata = `${JSON.stringify(root.flow ? [edit.foot, edit.line] : ["", ""])}\n`;
      assert.equal(await execute(output, ["-o=json", "-I=0", "[foot_comment,line_comment]"]), metadata);
      if (root.flow && edit.line && edit.foot) {
        assert.equal(await execute(`${root.input} # inline\n`, ['. foot_comment = "footer"']), expected);
      }
    } finally { await fs.destroy(); }
  });
}
