import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./helpers.test-support.js";

// Recorded GNU diffutils behavior: LC_CTYPE controls regex classes,
// LC_COLLATE controls ranges and directory order. -i still folds bytes.
for (const [env, order] of [
  [{ LC_ALL: "C" }, ["B", "a", "b", "z", "ä", "é"]],
  [{ LANG: "en_US.UTF-8" }, ["a", "ä", "b", "B", "é", "z"]],
  [{ LANG: "en_US.UTF-8", LC_COLLATE: "sv_SE.UTF-8" }, ["a", "b", "B", "é", "z", "ä"]],
  [{ LANG: "sv_SE.UTF-8", LC_COLLATE: "en_US.UTF-8", LC_ALL: "C.UTF-8" }, ["B", "a", "b", "z", "ä", "é"]],
] as const) test(`directory collation ${JSON.stringify(env)}`, async () => {
  const files = Object.fromEntries(["a", "B", "b", "z", "ä", "é"].map(name => [`left/${name}`, ""]));
  files["right/same"] = files["left/same"] = "";
  const result = await run("diff", ["-rq", "left", "right"], { files, env });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr],
    [1, order.map(name => `Only in left: ${name}\n`).join(""), ""]);
});

for (const buffered of [false, true]) {
  for (const [env, pattern, same] of [
    [{ LC_ALL: "C" }, "[[:alpha:]]", false],
    [{ LC_ALL: "C.UTF-8" }, "[[:alpha:]]", true],
    [{ LC_ALL: "C.UTF-8" }, "[a-z]", false],
    [{ LANG: "en_US.UTF-8" }, "[a-z]", true],
    [{ LANG: "sv_SE.UTF-8" }, "[a-z]", false],
    [{ LANG: "en_US.UTF-8", LC_COLLATE: "C" }, "[a-z]", false],
    [{ LANG: "en_US.UTF-8", LC_CTYPE: "C", LC_COLLATE: "C" }, "[[:alpha:]]", false],
  ] as const) test(`ignore pattern ${JSON.stringify(env)} ${pattern}, buffered=${buffered}`, async () => {
    const result = await run("diff", ["-I", `^${pattern}*$`, "left", "right"], {
      files: { left: "é\n", right: "ö\n" }, env, buffered,
    });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr],
      same ? [0, "", ""] : [1, "1c1\n< é\n---\n> ö\n", ""]);
  });
}

test("starting-file uses the directory's locale order", async () => {
  const result = await run("diff", ["-rq", "-S", "ä", "left", "right"], {
    files: { "left/a": "", "left/ä": "", "left/z": "", "left/same": "", "right/same": "" },
    env: { LC_ALL: "en_US.UTF-8" },
  });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "Only in left: ä\nOnly in left: z\n", ""]);
});

test("function context recognizes locale character classes", async () => {
  const result = await run("diff", ["-U0", "-L", "left", "-L", "right", "-F", "^[[:alpha:]]", "left", "right"], {
    files: { left: "é function\n1\n", right: "é function\n2\n" }, env: { LC_ALL: "C.UTF-8" },
  });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr],
    [1, "--- left\n+++ right\n@@ -2 +2 @@ é function\n-1\n+2\n", ""]);
});

test("GNU UTF-8 case-insensitive comparison still folds only ASCII bytes", async () => {
  const env = { LC_ALL: "C.UTF-8" };
  for (const [left, right, same] of [["A\n", "a\n", true], ["É\n", "é\n", false]] as const) {
    const result = await run("diff", ["-iq", "left", "right"], { files: { left, right }, env });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], same ? [0, "", ""] : [1, "Files left and right differ\n", ""]);
  }
  const result = await run("diff", ["-rqi", "--ignore-file-name-case", "left", "right"], {
    files: { "left/É": "", "right/é": "" }, env,
  });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "Only in left: É\nOnly in right: é\n", ""]);
});
