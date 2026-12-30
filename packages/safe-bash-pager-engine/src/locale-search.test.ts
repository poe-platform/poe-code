import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createPagerCommand } from "./index.js";

// Recorded util-linux more/glibc match classifications; output follows the
// noninteractive pager contract. No native executables are needed by the tests.
for (const name of ["more", "less"] as const) {
  for (const locale of ["C.UTF-8", "C"]) {
    for (const [pattern, subject, unicodeOnly] of [
      ["[[:alpha:]]", "é", true],
      ["[[:alpha:]]", "Ω", true],
      ["[[:alpha:]]", "中", true],
      ["[[:lower:]]", "é", true],
      ["[[:upper:]]", "Ω", true],
      ["[[:space:]]", "\u2003", true],
      ["[[:blank:]]", "\u2003", true],
      ["[[:alpha:]]", "a", false],
      ["[[:upper:]]", "A", false],
      ["[[:space:]]", " ", false],
      ["[[:digit:]]", "7", false],
      [".", "é", true],
      ...(name === "more" ? [
        ["é", "é", false],
        ["Ω", "Ω", false],
        ["資料", "資料", false],
        ["😀", "😀", false],
        ["heading", "heading", false],
        [String.raw`\(é\)\1`, "éé", false],
        [String.raw`é\*`, "é*", false],
      ] as const : []),
    ] as const) {
      test(`${name} ${locale} ${pattern} on ${JSON.stringify(subject)}`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        const input = Buffer.from(`skip\n${subject}\ntail\n`);
        const found = !unicodeOnly || locale === "C.UTF-8";
        for (const chunkSize of [1, 7, 65536]) {
          const output: Uint8Array[] = [];
          let stderr = "";
          const result = await createPagerCommand(name).execute({
            command: name, args: [`+/^${pattern}$`], cwd: "/", env: { LC_ALL: locale }, fs,
            signal: new AbortController().signal,
            stdin: (async function* () {
              for (let offset = 0; offset < input.length; offset += chunkSize) yield input.subarray(offset, offset + chunkSize);
            })(),
            stdout: { async write(bytes) { output.push(bytes.slice()); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.equal(result.exitCode, found ? 0 : 1);
          assert.equal(stderr, found ? "" : `${name}: Pattern not found\n`);
          assert.deepEqual(Buffer.concat(output), found ? input.subarray(5) : input);
        }
      });
    }
  }
}
