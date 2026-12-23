import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./helpers.test-support.js";

for (const buffered of [false, true]) {
  // Recorded GNU diffutils 3.10 output, including the original UTF-8 bytes in C.
  for (const [locale, line, expanded, tabbed] of [
    ["C", "ab", "ab       | ac", "ab    |\tac"],
    ["C", "aéb", "aéb       | ac", "aéb    |\tac"],
    ["C", "a界b", "a界b       | ac", "a界b    |\tac"],
    ["C.UTF-8", "ab", "ab       | ac", "ab    |\tac"],
    ["C.UTF-8", "aéb", "aéb      | ac", "aéb   |\tac"],
    ["C.UTF-8", "a界b", "a界b     | ac", "a界b  |\tac"],
  ] as const) {
    for (const expand of [false, true]) test(`side-by-side ${locale}, ${line}, expand=${expand}, buffered=${buffered}`, async () => {
      const chunks: Uint8Array[] = [];
      const result = await run("diff", ["-I", "NEVER_MATCH", "-y", ...(expand ? ["-W19", "-t"] : ["-W15"]), "left", "right"], {
        files: { left: `start\n${line}\nend\n`, right: "start\nac\nend\n" },
        env: { LC_ALL: locale }, buffered,
        stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
      });
      assert.deepEqual([result.exitCode, result.stderr], [1, ""]);
      assert.deepEqual(Buffer.concat(chunks), Buffer.from(expand
        ? `start      start\n${expanded}\nend        end\n`
        : `start\tstart\n${tabbed}\nend\tend\n`));
    });
  }

  test(`C locale preserves invalid UTF-8 bytes (buffered=${buffered})`, async () => {
    const chunks: Uint8Array[] = [];
    const result = await run("diff", ["-I", "NEVER_MATCH", "-y", "-W19", "-t", "left", "right"], {
      files: { left: Buffer.from([97, 255, 98, 10]), right: "ac\n" }, env: { LC_ALL: "C" }, buffered,
      stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
    });
    assert.deepEqual([result.exitCode, result.stderr], [1, ""]);
    assert.deepEqual(Buffer.concat(chunks), Buffer.concat([Buffer.from([97, 255, 98]), Buffer.from("       | ac\n")]));
  });

  test(`C locale non-ASCII output still obeys the byte limit (buffered=${buffered})`, async () => {
    const result = await run("diff", ["-I", "NEVER_MATCH", "-y", "-W19", "-t", "left", "right"], {
      files: { left: "界".repeat(32) + "\n", right: "ac\n" }, env: { LC_ALL: "C" }, buffered,
      options: { maxOutputBytes: 64 },
    });
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /output byte limit exceeded/u);
  });
}

for (const [env, spaces] of [
  [{ LC_ALL: "C", LC_CTYPE: "C.UTF-8", LANG: "C.UTF-8" }, 7],
  [{ LC_ALL: "C.UTF-8", LC_CTYPE: "C", LANG: "C" }, 5],
  [{ LC_ALL: "", LC_CTYPE: "C", LANG: "C.UTF-8" }, 7],
  [{ LC_CTYPE: "C.UTF-8", LANG: "C" }, 5],
  [{ LC_CTYPE: "", LANG: "C.UTF-8" }, 5],
  [{ LANG: "POSIX" }, 7],
  [{}, 7],
] as const) test(`side-by-side character locale precedence ${JSON.stringify(env)}`, async () => {
  const result = await run("diff", ["-y", "-W19", "-t", "left", "right"], {
    files: { left: "a界b\n", right: "ac\n" }, env,
  });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, `a界b${" ".repeat(spaces)}| ac\n`, ""]);
});
