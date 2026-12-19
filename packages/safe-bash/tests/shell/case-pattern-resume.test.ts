import assert from "node:assert/strict";
import test from "node:test";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

for (const multipleClauses of [false, true]) {
  for (const fallback of ["p".repeat(128), '"$(say absent)"']) {
    test(`case checks each prefix pattern at most once across fallback: clauses=${multipleClauses}, pattern=${fallback.length}`, async context => {
      const { shell } = setup();
      context.after(() => shell.dispose());
      const patterns = Array.from({ length: 20 }, (_, i) => `item${i}`);
      const prefix = multipleClauses
        ? `${patterns.slice(0, 10).join("|")}) :;; ${patterns.slice(10).join("|")}`
        : patterns.join("|");
      let checks = 0;
      const original = String.prototype.indexOf;
      const probe = context.mock.method(String.prototype, "indexOf", function (this: string, search: string, position?: number) {
        if (search === "*" && this.startsWith("item")) checks++;
        return original.call(this, search, position);
      });
      const result = await shell.exec(`for ((i=0;i<3;i++)); do case absent in ${prefix}|${fallback}) :;; *) :;; esac; done; say "$i"`);
      probe.mock.restore();
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "3\n");
      assert.ok(checks <= patterns.length * 3, `prefix patterns replayed: ${checks}`);
    });
  }
}

test("case fallback keeps the original subject and applies pattern mutations once", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    subject=absent; count=0
    case "$subject" in
      item0) say wrong-prefix;;
      item1|$((subject=1,count+=1))|absent) say "matched:$subject:$count";;
    esac
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "matched:1:1\n");
});

test("case fallback retains work charged to the matching budget", async context => {
  const { shell } = setup({ limits: { maxExpansionBytes: 400 } });
  context.after(() => shell.dispose());
  const pattern = `"$(say ${"p".repeat(30)})"`;
  assert.equal((await shell.exec(`case absent in ${pattern}) :;; esac`)).exitCode, 0);
  const prefix = Array.from({ length: 30 }, (_, i) => `item${i}`).join("|");
  assert.equal((await shell.exec(`case absent in ${prefix}) :;; esac`)).exitCode, 0);
  await assert.rejects(shell.exec(`case absent in ${prefix}|${pattern}) :;; esac`),
    error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
});

for (const subject of ["p".repeat(128), "absent", ""]) {
  test(`case resumes a long pattern with subject length ${subject.length}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`case '${subject}' in item0|item1) status 9;; ${"p".repeat(128)}) status 7;; esac`);
    assert.equal(result.exitCode, subject.startsWith("p") ? 7 : 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
  });
}

for (const terminator of [";;", ";&", ";;&"]) {
  test(`case fallback preserves expansion order and ${terminator}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`
      count=0
      for ((i=0;i<2;i++)); do
        case absent in
          item0|item1) say wrong-prefix;;
          item2|${"p".repeat(128)}|"$(say pattern >&2; say absent)"|"\${skipped:=wrong}")
            ((count+=1)); say "match:$count" ${terminator}
          "$(say tail-pattern >&2; say absent)") ((count+=1)); say "tail:$count";;
        esac
      done
      say "done:$count:\${skipped-unset}"
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, terminator === ";;&" ? "pattern\ntail-pattern\npattern\ntail-pattern\n" : "pattern\npattern\n");
    assert.equal(result.stdout, terminator === ";;" ? "match:1\nmatch:2\ndone:2:unset\n" : "match:1\ntail:2\nmatch:3\ntail:4\ndone:4:unset\n");
  });
}
