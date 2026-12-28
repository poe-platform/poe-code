import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import { loadYaml } from "./nodes.js";

// Recorded with Mike yq 4.54.3. Compare YAML values and trailing annotations;
// header placement and blank-line presentation are separate compatibility cases.
const fixtures = [
  { input: "- id: 1\n- id: 1\n\n# footer\n", ids: [1, 1], footer: "footer" },
  { input: "# head\n- id: 2\n- id: 1\n\n# first footer\n# second footer\n", ids: [2, 1], footer: "first footer\nsecond footer" },
  { input: "- id: 2\n- id: 1\n", ids: [2, 1], footer: "" },
];

for (const fixture of fixtures) {
  for (const expression of ["unique", "unique_by(.id)", "sort_by(.id)", "reverse", ".", "pick([0])", "group_by(.id)"]) {
    test(`sequence footer: ${expression} on ${JSON.stringify(fixture.input)}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const yaml = await loadYaml();
      const command = createYqCommand();
      const footer = expression === "group_by(.id)" ? "" : fixture.footer;
      const ids = expression.startsWith("unique") ? [...new Set(fixture.ids)]
        : expression === "sort_by(.id)" ? [...fixture.ids].sort()
        : expression === "reverse" ? [...fixture.ids].reverse()
        : expression === "pick([0])" ? fixture.ids.slice(0, 1) : fixture.ids;
      const expected = expression === "group_by(.id)"
        ? [...new Set(ids)].map(id => ids.filter(value => value === id).map(id => ({ id })))
        : ids.map(id => ({ id }));
      try {
        for (const metadata of [false, true]) {
          let stdout = "", stderr = "", live = 0;
          const result = await command.execute({
            command: "yq", ...createCommandArguments(metadata
              ? ["-o=json", "-I=0", `${expression} | foot_comment`, "-"]
              : [expression, "-"]),
            cwd: "/", env: {}, fs, stdin: toByteSource(fixture.input),
            signal: new AbortController().signal,
            memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.deepEqual([result.exitCode, stderr, live], [0, "", 0]);
          if (metadata) assert.equal(stdout, `${JSON.stringify(footer)}\n`);
          else {
            assert.deepEqual(yaml.parse(stdout), expected);
            if (footer) assert.ok(stdout.endsWith(footer.split("\n").map(line => `# ${line}\n`).join("")), stdout);
            else assert.ok(!stdout.includes("footer"), stdout);
          }
        }
      } finally { await fs.destroy(); }
    });
  }
}

for (const transform of ["unique", "unique_by(.id)", "sort_by(.id)", "reverse"]) {
  const input = fixtures[0]!.input;
  for (const fixture of [
    { input, expression: `. as $source | ${transform} | . foot_comment = "changed" | [foot_comment, ($source | foot_comment)]`, expected: '["changed","footer"]\n' },
    { input, expression: `. foot_comment = "" | ${transform} | foot_comment`, expected: '""\n' },
    { input, expression: `. foot_comment = "edited" | ${transform} | foot_comment`, expected: '"edited"\n' },
    { input, expression: `${transform} | reverse | unique | pick([0]) | foot_comment`, expected: '"footer"\n' },
    { input, expression: `${transform} | group_by(.id) | foot_comment`, expected: '""\n' },
    { input: "-\n  - id: 1\n  - id: 1\n\n# footer\n", expression: `.[] | ${transform} | foot_comment`, expected: '""\n' },
  ]) test(`sequence footer ownership: ${fixture.expression}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "";
    try {
      const result = await createYqCommand().execute({
        command: "yq", ...createCommandArguments(["-o=json", "-I=0", fixture.expression, "-"]),
        cwd: "/", env: {}, fs, stdin: toByteSource(fixture.input),
        signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual([result.exitCode, stdout, stderr], [0, fixture.expected, ""]);
    } finally { await fs.destroy(); }
  });
}
