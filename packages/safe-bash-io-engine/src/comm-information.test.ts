import assert from "node:assert/strict";
import { test } from "node:test";
import { createCommandArguments, shellValueFromBytes } from "safe-bash-contracts";
import { gnuInformation, gnuInformationSync } from "./gnu-information.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";

// GNU coreutils 9.4 comm.c validates each delimiter before the next getopt case.
for (const option of ["--help", "--version", "--he", "--ver"]) {
  for (const spelling of ["--out", "--output-delimiter"]) {
    for (const preceding of [[`${spelling}=:`, `${spelling}=|`], [spelling, ":", spelling, "|"]]) {
      test(`comm defers conflicting delimiters before ${option}: ${preceding.join(" ")}`, () => {
        assert.equal(gnuInformationSync("comm", [...preceding, option]), undefined);
        assert.equal(gnuInformationSync("comm", [option, ...preceding]), gnuInformationSync("comm", [option]));
      });
    }
    for (const value of [":", "", "--help"]) {
      test(`comm accepts repeated ${JSON.stringify(value)} before ${option} with ${spelling}`, () => {
        assert.equal(gnuInformationSync("comm", [`${spelling}=${value}`, spelling, value, option]),
          gnuInformationSync("comm", [option]));
      });
    }
  }
}

test("comm asynchronous information preserves raw delimiter equality", async () => {
  for (const second of [0xfe, 0xff]) {
    const values = createCommandArguments([
      "--out", shellValueFromBytes(Uint8Array.of(0xfe)),
      shellValueFromBytes(Uint8Array.of(...new TextEncoder().encode("--out="), second)), "--help",
    ]);
    let stdout = "";
    const result = await gnuInformation("comm", {
      command: "comm", args: values.args, argumentValues: values, cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(),
      stdin: (async function* () { yield assert.fail("must not read stdin"); })(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write() { assert.fail("must leave diagnostics to comm"); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual(result, second === 0xfe ? { exitCode: 0 } : undefined);
    assert.equal(stdout, second === 0xfe ? gnuInformationSync("comm", ["--help"]) : "");
  }
});
