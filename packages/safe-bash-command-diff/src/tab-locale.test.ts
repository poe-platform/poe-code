import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { filesystem, run } from "./helpers.test-support.js";
import { evalSyncDiff } from "./sync.js";

// Recorded GNU diffutils 3.10 and 3.12 C/POSIX results; UTF-8 uses the 3.12 profile.
const locales = [
  [{ LC_ALL: "C", LC_CTYPE: "C.UTF-8", LANG: "C.UTF-8" }, 4],
  [{ LC_ALL: "POSIX", LC_CTYPE: "C.UTF-8" }, 4],
  [{ LC_ALL: "C.UTF-8", LC_CTYPE: "C", LANG: "C" }, 2],
  [{ LC_ALL: "", LC_CTYPE: "C", LANG: "C.UTF-8" }, 4],
  [{ LC_CTYPE: "C.UTF-8", LANG: "C" }, 2],
  [{ LC_ALL: "", LC_CTYPE: "", LANG: "POSIX" }, 4],
  [{ LC_CTYPE: "", LANG: "C.UTF-8" }, 2],
  [{}, 4],
] as const;
const args = ["-a", "--tabsize=4", "--label=left", "--label=right"];

for (const count of [2, 4]) test(`sync tab comparison defaults to C, spaces=${count}`, () => {
  assert.equal(evalSyncDiff(undefined, [...args, "-E", "left", "right"], path =>
    path === "left" ? Buffer.from("f09f998209580a", "hex") : Buffer.from(`🙂${" ".repeat(count)}X\n`)),
  count === 4 ? "" : undefined);
});

for (const buffered of [false, true]) for (const [env, emojiSpaces] of locales) {
  for (const [hex, spaces] of [
    ["f09f9982", emojiSpaces], ["f09f9982f09f9982", 4], ["61", 3],
  ] as const) {
    const prefix = Buffer.from(hex, "hex");
    const left = Buffer.concat([prefix, Buffer.from("\tX\n")]);
    const expanded = Buffer.concat([prefix, Buffer.from(" ".repeat(spaces) + "X\n")]);
    const name = `${hex}, ${JSON.stringify(env)}, buffered=${buffered}`;
    for (const count of [2, 3, 4]) test(`tab comparison locale ${name}, spaces=${count}`, async () => {
      const right = Buffer.concat([prefix, Buffer.from(" ".repeat(count) + "X\n")]);
      const result = await run("diff", ["-I", "NEVER_MATCH", ...args, "-E", "-q", "left", "right"], {
        buffered, env, files: { left, right },
      });
      try {
        assert.deepEqual([result.exitCode, result.stdout, result.stderr],
          count === spaces ? [0, "", ""] : [1, "Files left and right differ\n", ""]);
      } finally { await result.fs.destroy(); }
    });
    for (const unified of [false, true]) test(`tab display locale ${name}, unified=${unified}`, async () => {
      const right = Buffer.concat([prefix, Buffer.from("    X\n")]);
      const chunks: Uint8Array[] = [];
      const result = await run("diff", ["-I", "NEVER_MATCH", ...args, "-t", ...(unified ? ["-U0"] : []), "left", "right"], {
        buffered, env, files: { left, right },
        stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
      });
      try {
        assert.deepEqual([result.exitCode, result.stderr], [1, ""]);
        assert.deepEqual(Buffer.concat(chunks), Buffer.concat([
          Buffer.from(unified ? "--- left\n+++ right\n@@ -1 +1 @@\n-" : "1c1\n< "),
          expanded, Buffer.from(unified ? "+" : "---\n> "), right,
        ]));
        assert.deepEqual(Buffer.from(await readFuseFile(result.fs, "/work/left")), left);
        assert.deepEqual(Buffer.from(await readFuseFile(result.fs, "/work/right")), right);
      } finally { await result.fs.destroy(); }
    });
  }
}

for (const buffered of [false, true]) for (const locale of ["C", "C.UTF-8"]) {
  for (const route of ["one-byte-file", "reused-stdin"] as const) for (const count of [2, 4]) {
    test(`tab locale chunk boundaries ${locale}, ${route}, spaces=${count}, buffered=${buffered}`, async () => {
      const left = Buffer.from("f09f998209580a", "hex");
      const right = Buffer.from(`🙂${" ".repeat(count)}X\n`);
      const fs = await filesystem({ left, right });
      const input = (async function* () {
        const chunk = new Uint8Array(1);
        for (const byte of left) { chunk[0] = byte; yield chunk; }
      })();
      try {
        const result = await run("diff", ["-I", "NEVER_MATCH", ...args, "-E", "-q", route === "reused-stdin" ? "-" : "left", "right"], {
          buffered, env: { LC_ALL: locale }, input,
          fs: { ...fs, async read(ino, fh, offset, length, options) {
            return fs.read(ino, fh, offset, Math.min(length, 1), options);
          } },
        });
        assert.deepEqual([result.exitCode, result.stdout, result.stderr],
          count === (locale === "C" ? 4 : 2) ? [0, "", ""] : [1, "Files left and right differ\n", ""]);
      } finally { await input.return(); await fs.destroy(); }
    });
  }
}
