import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";

// Exact YAML and root/child footer ownership recorded with Mike yq 4.55.1.
// The minimal cases also agree with 4.53.3.
for (const [source, child] of [
  ["a: cat", ".a | key"],
  ["- cat", ".[0]"],
  ["a: &cat cat\nb: *cat", ".b | key"],
  ["- &cat cat\n- *cat", ".[1]"],
  ["- [cat]", ".[0]"],
]) {
  for (const header of ["", "# header\n"]) for (const inline of ["", " # inline"]) {
    test(`attached footer round trip: ${JSON.stringify(header + source + inline)}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const command = createYqCommand();
      const query = `[foot_comment, (${child} | foot_comment)] | @json`;
      const body = `${header}${source}${inline}\n`;
      const input = `${body}# child note\n`;
      const execute = async (input: string, expression: string) => {
        let stdout = "", stderr = "", live = 0;
        await writeFuseFile(fs, "/input.yml", new TextEncoder().encode(input));
        const result = await command.execute({
          command: "yq", ...createCommandArguments([expression, "/input.yml"]),
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: toByteSource(""),
          memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual([result.exitCode, stderr, live], [0, "", 0]);
        return stdout;
      };
      try {
        assert.equal(await execute(input, query), '["","child note"]\n');
        for (const expression of [".", '. foot_comment=""']) {
          const output = await execute(input, expression);
          assert.equal(output, input);
          assert.equal(await execute(output, query), '["","child note"]\n');
          const edited = await execute(output, `(${child}) foot_comment="changed"`);
          assert.equal(edited, `${body}# changed\n`);
          assert.equal(await execute(edited, query), '["","changed"]\n');
          const cleared = await execute(edited, `(${child}) foot_comment=""`);
          assert.equal(cleared, body);
          assert.equal(await execute(cleared, query), '["",""]\n');
        }
        // Saved roots retain ownership, and edits leave the saved source intact.
        assert.equal(await execute(input, '. as $source | $source'), input);
        assert.equal(await execute(input, `. as $source | ((${child}) foot_comment="changed") | $source`), input);
        assert.equal(await execute(input, `. as $source | (., ($source | ${query}))`),
          `${input}["","child note"]\n`);
        const rootEdited = await execute(input, '. foot_comment="root"');
        assert.equal(rootEdited, `${input}# root\n`);
        assert.equal(await execute(rootEdited, query), '["","child note\\nroot"]\n');
        assert.equal(await execute(input, '. foot_comment="root" | . foot_comment=""'), input);
      } finally { await fs.destroy(); }
    });
  }
}
