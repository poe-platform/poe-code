import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";

// Root/child query expectations recorded with Mike yq 4.53.3 and 4.55.1.
const footer = "# footer one\n# footer two\n";
const cases = [
  { name: "block map root", input: `a: cat\n\n${footer}`, expression: ". | foot_comment", stdout: "footer one\nfooter two\n" },
  { name: "last map key", input: `a: cat\n\n${footer}`, expression: ".a | key | foot_comment", stdout: "\n" },
  { name: "edited root", input: `a: cat\n\n${footer}`, expression: '. foot_comment="new" | foot_comment', stdout: "new\n" },
  { name: "root header", input: `a: cat\n\n${footer}`, expression: ". | head_comment", stdout: "\n" },
  { name: "block sequence root", input: "- cat\n\n# footer\n", expression: ". | foot_comment", stdout: "footer\n" },
  { name: "last sequence item", input: "- cat\n\n# footer\n", expression: ".[0] | foot_comment", stdout: "\n" },
  { name: "flow root", input: "{a: cat}\n\n# footer\n", expression: ". | foot_comment", stdout: "footer\n" },
  { name: "no footer", input: "a: cat\n", expression: ". | foot_comment", stdout: "\n" },
];

for (const [source, child, value] of [["a: cat", ".a | key", ".a"], ["- cat", ".[0]", ".[0]"]]) {
  const input = `${source} # inline\n\n${footer}`;
  cases.push(
    { name: `${source}: round trip`, input, expression: ".", stdout: input },
    { name: `${source}: inline comment`, input, expression: `${value} | line_comment`, stdout: "inline\n" },
    { name: `${source}: edit root footer preserves inline comment`, input, expression: '. foot_comment="new"', stdout: `${source} # inline\n# new\n` },
    { name: `${source}: delete root footer preserves inline comment`, input, expression: '. foot_comment=""', stdout: `${source} # inline\n` },
    { name: `${source}: delete child footer preserves root`, input, expression: `(${child}) foot_comment=""`, stdout: input },
    { name: `${source}: edit child footer preserves root`, input, expression: `(${child}) foot_comment="child" | foot_comment`, stdout: "footer one\nfooter two\n" },
    { name: `${source}: attached footer belongs to child`, input: `${source}\n${footer}`, expression: `${child} | foot_comment`, stdout: "footer one\nfooter two\n" },
    { name: `${source}: attached footer does not belong to root`, input: `${source}\n${footer}`, expression: ". | foot_comment", stdout: "\n" },
  );
}

// Immediate footers after block sequence children belong to the root, while
// flow/scalar children keep their own footers (recorded with yq 4.54.3).
for (const source of ["- id: 1\n- id: 2\n", "- - one\n  - two\n"]) {
  for (const gap of ["", "\n"]) {
    const input = `${source}${gap}${footer}`;
    cases.push(
      { name: `${source}: root and child with gap ${gap.length}`, input, expression: '[foot_comment, (.[-1] | foot_comment)] | @json', stdout: '["footer one\\nfooter two",""]\n' },
      { name: `${source}: replace root with gap ${gap.length}`, input, expression: '. foot_comment="new" | [foot_comment, (.[-1] | foot_comment)] | @json', stdout: '["new",""]\n' },
      { name: `${source}: clear root with gap ${gap.length}`, input, expression: '. foot_comment="" | [foot_comment, (.[-1] | foot_comment)] | @json', stdout: '["",""]\n' },
      { name: `${source}: serialize replacement with gap ${gap.length}`, input, expression: '. foot_comment="new"', stdout: `${source}# new\n` },
      { name: `${source}: serialize removal with gap ${gap.length}`, input, expression: '. foot_comment=""', stdout: source },
      { name: `${source}: clear child with gap ${gap.length}`, input, expression: '.[-1] foot_comment="" | foot_comment', stdout: "footer one\nfooter two\n" },
    );
  }
}

for (const source of ["- {id: 2}\n", "- [one, two]\n", "- {}\n", "- []\n", "- two\n"]) {
  cases.push({ name: `${source}: immediate child footer`, input: `${source}${footer}`, expression: '. foot_comment="" | [foot_comment, (.[-1] | foot_comment)] | @json', stdout: '["","footer one\\nfooter two"]\n' });
}

for (const source of ["- id: 2 # inline\n", "- - two # inline\n"]) {
  const input = `${source}  # nested footer\n`;
  cases.push(
    { name: `${source}: clear root preserves nested annotations`, input, expression: '. foot_comment=""', stdout: input },
    { name: `${source}: clear root preserves inline comment`, input: `${source}${footer}`, expression: '. foot_comment=""', stdout: source },
  );
}

for (const fixture of cases) test(`yq root footer: ${fixture.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "", live = 0;
  try {
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments([fixture.expression, "-"]),
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: toByteSource(fixture.input),
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(live, 0);
    assert.deepEqual([result.exitCode, stdout, stderr], [0, fixture.stdout, ""]);
  } finally {
    await fs.destroy();
  }
});
