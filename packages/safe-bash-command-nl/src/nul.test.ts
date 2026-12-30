import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createNlCommand } from "./index.js";

// Recorded GNU nl 9.4 output in C and C.UTF-8, including unnumbered padding.
for (const locale of ["C", "C.UTF-8"]) {
  for (const [section, delimiter] of [["h", "\\:\\:\\:\n"], ["b", ""], ["f", "\\:\n"]] as const) {
    for (const [pattern, input, expected] of [
      ["^.$", "\0\nx\n", "  \0\n1|x\n"],
      ["a.b", "a\0b\naxb\n", "  a\0b\n1|axb\n"],
      ["^.*$", "\0\na\0b\nx\n", "  \0\n  a\0b\n1|x\n"],
      ["^[^a]$", "\0\nx\na\n", "1|\0\n2|x\n  a\n"],
      ["x", "a\0x\nx\n\0\n", "1|a\0x\n2|x\n  \0\n"],
      ["^a**$", "\0\naaa\n\na\0\n", "  \0\n1|aaa\n2|\n  a\0\n"],
    ] as const) {
      for (const namedFile of [false, true]) {
        test(`nl ${section} ${pattern} with NUL in ${locale} via ${namedFile ? "file" : "fragmented stdin"}`, async () => {
          const inputBytes = Buffer.from(delimiter + input);
          const fs = createMemoryFuseFileSystem();
          if (namedFile) await writeFuseFile(fs, "/input", inputBytes);
          const values = createCommandArguments(["-w1", "-s|", `-${section}`, `p${pattern}`, ...(namedFile ? ["/input"] : [])]);
          const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
          const result = await createNlCommand().execute({
            command: "nl", args: values.args, argumentValues: values,
            cwd: "/", env: { LC_ALL: locale }, fs,
            stdin: namedFile ? toByteSource("") : (async function* () {
              for (const byte of inputBytes) yield Uint8Array.of(byte);
            })(),
            stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
            stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
            signal: new AbortController().signal,
          });
          assert.equal(result.exitCode, 0);
          assert.equal(Buffer.concat(stderr).length, 0);
          assert.deepEqual(Buffer.concat(stdout), Buffer.from((delimiter ? "\n" : "") + expected));
        });
      }
    }
  }
}
