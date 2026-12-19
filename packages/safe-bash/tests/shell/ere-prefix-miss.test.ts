import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

for (const length of [1024, 65536]) {
  test(`anchored prefix misses skip ASCII scans of ${length}-character suffixes`, async context => {
    const { shell } = setup({ env: { subject: "other:" + "x".repeat(length) } });
    context.after(() => shell.dispose());
    const charCodeAt = String.prototype.charCodeAt;
    let reads = 0;
    String.prototype.charCodeAt = function (index: number) {
      if (this.length >= length && this.startsWith("other:")) reads++;
      return charCodeAt.call(this, index);
    };
    try {
      const result = await shell.exec(`
        [[ ok:1 =~ ^ok:([0-9]+)$ ]];
        for ((i=0;i<4;i++)); do [[ $subject$i =~ ^ok:([0-9]+)$ ]] && exit 1; done;
        say "$i \${#BASH_REMATCH[@]}";
      `);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "4 0\n");
      assert.equal(reads, 0, "a definite prefix miss must not scan the unused suffix");
    } finally {
      String.prototype.charCodeAt = charCodeAt;
    }
  });
}

const cases = [
  ["^ok:([0-9]+)$", "ok:12", "0:<ok:12>:<12>"],
  ["^ok:([0-9]+)$", "other:12", "1:<>:<>"],
  ["^ok:([0-9]+)$", "o", "1:<>:<>"],
  ["^ok:([0-9]+)$", "", "1:<>:<>"],
  ["^ok?([0-9]+)$", "o12", "0:<o12>:<12>"],
  ["^ok*([0-9]+)$", "o12", "0:<o12>:<12>"],
  ["^ok+([0-9]+)$", "okkk12", "0:<okkk12>:<12>"],
  ["^o?([0-9]+)$", "12", "0:<12>:<12>"],
  ["^(ok:)?([0-9]+)$", "12", "0:<12>:<>"],
  ["^ok:([0-9]+)|other$", "other", "0:<other>:<>"],
  ["^(ok|other):([0-9]+)$", "other:12", "0:<other:12>:<other>"],
  ["ok:([0-9]+)$", "other:ok:12", "0:<ok:12>:<12>"],
  ["^ok:([0-9]+)", "ok:12suffix", "0:<ok:12>:<12>"],
] as const;

for (const locale of ["C", "C.UTF-8", "en_US.UTF-8"]) {
  test(`anchored prefix checks preserve captures and regex semantics in ${locale}`, async context => {
    const { shell } = setup({ env: { LC_ALL: locale } });
    context.after(() => shell.dispose());
    const unicodeCases = locale === "C" ? [] : [
      ["^ok:([0-9]+)$", "other:é", "1:<>:<>"],
      ["^ok:(.+)$", "ok:é", "0:<ok:é>:<é>"],
    ] as const;
    for (const [pattern, subject, expected] of [...cases, ...unicodeCases]) {
      const result = await shell.exec(`
        [[ seed =~ ^(seed)$ ]];
        for i in 1 2; do
          [[ $subject =~ $pattern ]];
          result="$?:<\${BASH_REMATCH[0]}>:<\${BASH_REMATCH[1]}>";
        done;
        say "$result";
      `, { env: { pattern, subject } });
      assert.equal(result.exitCode, 0, pattern);
      assert.equal(result.stderr, "", pattern);
      assert.equal(result.stdout, expected + "\n", pattern);
    }
  });
}

test("cached anchored patterns respect nocasematch and variable pattern changes", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    for mode in off on off; do
      if [[ $mode == on ]]; then shopt -s nocasematch; else shopt -u nocasematch; fi;
      for pattern in '^ok:([0-9]+)$' '^OK:([0-9]+)$'; do
        [[ OK:12 =~ $pattern ]];
        say "$?:<\${BASH_REMATCH[0]}>:<\${BASH_REMATCH[1]}>";
      done;
    done;
  `);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, ["1:<>:<>", ...Array(3).fill("0:<OK:12>:<12>"), "1:<>:<>", "0:<OK:12>:<12>", ""].join("\n"));
});
