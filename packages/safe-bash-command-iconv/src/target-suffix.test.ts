import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { run } from "./helpers.js";
import { Budget, settings } from "./internal.js";
import { parse } from "./options.js";

// glibc 2.31 gconv_open.c accepts empty suffixes and comma-separated modifiers.
const cases = [
  { to: "ASCII//", discard: false, transliterate: false, inputHex: "41", stdoutHex: "41" },
  ...["IGNORE,TRANSLIT", "TRANSLIT,IGNORE", "iGnOrE,tRaNsLiT", "IGNORE//TRANSLIT", "TRANSLIT//IGNORE"].map(suffix => ({
    to: `ASCII//${suffix}`, discard: true, transliterate: "C", inputHex: "c3a9", stdoutHex: "3f",
  })),
];

for (const fixture of cases) {
  const args = ["-f", "UTF-8", "-t", fixture.to];
  test(`parse target ${fixture.to}`, () => {
    const signal = new AbortController().signal;
    const budget = new Budget({
      command: "iconv", args, cwd: "/", env: { LC_ALL: "C" }, signal,
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(new Uint8Array()),
      stdout: { async write() {} }, stderr: { async write() {} },
    }, settings({}), signal, signal, { closed: false });
    assert.deepEqual(parse(budget), {
      from: "utf8", to: "ascii", discard: fixture.discard, transliterate: fixture.transliterate,
      verbose: false, output: undefined, files: ["-"],
    });
  });
  test(`convert target ${fixture.to}`, async () => {
    assert.deepEqual(await run(args, Buffer.from(fixture.inputHex, "hex")), {
      exitCode: 0, stdoutHex: fixture.stdoutHex, stderrHex: "",
    });
  });
}

test("empty target suffix preserves strict conversion and avoids locale lookup", async () => {
  const overrides = { get env(): never { throw new Error("unneeded locale lookup"); } };
  const result = await run(["-f", "UTF-8", "-t", "ASCII//"], Buffer.from("Aé"), {}, overrides);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdoutHex, "41");
  assert.equal(Buffer.from(result.stderrHex, "hex").toString(), "iconv: illegal input sequence at position 1\n");
});

test("comma modifiers retain nonzero status when invalid input is discarded", async () => {
  assert.deepEqual(await run(["-f", "UTF-8", "-t", "ASCII//IGNORE,TRANSLIT"], Uint8Array.of(0xff, 0xc3, 0xa9)), {
    exitCode: 1, stdoutHex: "3f", stderrHex: "",
  });
});

test("unsupported target names and modifiers reject before input acquisition", async () => {
  let acquired = 0;
  const overrides = { get stdin(): never { acquired++; throw new Error("unexpected input acquisition"); } };
  for (const to of ["NO_SUCH_ENCODING//", "NO_SUCH_ENCODING//IGNORE,TRANSLIT", "ASCII//IGNORE,UNKNOWN", "ASCII,IGNORE", "ASCII/IGNORE"]) {
    const result = await run(["-f", "UTF-8", "-t", to], undefined, {}, overrides);
    assert.equal(result.exitCode, 1, to);
    assert.equal(result.stdoutHex, "", to);
    assert.ok(Buffer.from(result.stderrHex, "hex").toString().includes("unsupported encoding"), to);
  }
  assert.equal(acquired, 0);
});

test("target suffixes retain argument and work admission limits before input acquisition", async () => {
  let acquired = 0;
  const overrides = { get stdin(): never { acquired++; throw new Error("unexpected input acquisition"); } };
  const to = `ASCII//${"IGNORE,".repeat(32)}TRANSLIT`;
  for (const limits of [{ maxArgumentBytes: 64 }, { maxWork: 64 }]) {
    const result = await run(["-f", "UTF-8", "-t", to], undefined, { limits }, overrides);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdoutHex, "");
    assert.ok(Buffer.from(result.stderrHex, "hex").toString().includes("limit exceeded"));
  }
  assert.equal(acquired, 0);
});
