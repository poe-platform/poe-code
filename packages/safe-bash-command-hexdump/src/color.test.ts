import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts";
import { run } from "./test-helpers.js";

// Recorded contract: util-linux v2.40.4 hexdump.1.adoc Colors and
// hexdump-display.c color_cond/print. No host reference executable is run.
const options = { dialect: "util-linux" as const };
const red = (text: string) => `\x1b[31m${text}\x1b[0m`;
const green = (text: string) => `\x1b[32m${text}\x1b[0m`;
const cyan = (text: string) => `\x1b[36m${text}\x1b[0m`;
const terminal: NonNullable<CommandContext["shellPredicates"]> = {
  variable: () => false, reference: () => false, option: () => false,
  terminal: descriptor => descriptor === 1,
};

for (const [label, format, input, expected] of [
  ["unconditional and prefix", '2/1 " %02x_L[red] " "\\n"', [65, 66], red(" 41") + " " + red(" 42") + "\n"],
  ["numeric first match", '2/1 "%02x_L[green:0x41,red:0102] " "\\n"', [65, 66], green("41") + " " + red("42") + "\n"],
  ["string condition", '1/2 "%s_L[green:AB,red]\\n"', [65, 66, 65, 67], green("AB") + "\n" + red("AC") + "\n"],
  ["offset and inversion", '2/2 "%04x_L[green:0xAA55@2-3,!red:0xAA55@2-3] " "\\n"', [0, 0, 85, 170, 0, 0, 0, 0], "0000 " + green("aa55") + "\n0000 0000\n"],
  ["inverted mismatch", '2/2 "%04x_L[green:0xAA55@2-3,!red:0xAA55@2-3] " "\\n"', [0, 0, 1, 0], "0000 " + red("0001") + "\n"],
  ["range across units", '4/1 "%02x_L[red@1-2] " "\\n"', [1, 2, 3, 4], "01 " + red("02") + " " + red("03") + " 04\n"],
  ["address and final offset", '"%02_ax_L[cyan]:" 1/1 "%02x\\n" "%02_Ax_L[cyan]\\n"', [65], cyan("00") + ":41\n" + cyan("01") + "\n"],
  ["partial value zero padding", '1/2 "%04x_L[green:0101]\\n"', [65], green("0041") + "\n"],
] as const) {
  test(`color units: ${label}`, async () => {
    const result = await run(["--color=always", "-e", format], Uint8Array.from(input), options);
    assert.deepEqual(result, { exitCode: 0, stdout: Buffer.from(expected).toString("hex"), stderr: "" });
  });
}

for (const [args, overrides, colored] of [
  [[], {}, false], [["-L"], {}, false], [["--color"], {}, false],
  [["--color=auto"], { shellPredicates: terminal }, true],
  [["-Lalways"], {}, true], [["-vLalways"], {}, true],
  [["--color=never"], { shellPredicates: terminal }, false],
  [["--color=always", "--color=never"], {}, false],
  [["--color=auto"], { shellPredicates: terminal, env: { TERM: "dumb" } }, false],
] as const) test(`color mode ${args.join(" ")} terminal=${"shellPredicates" in overrides}`, async () => {
  const result = await run(["-e", '1/1 "%02x_L[red]\\n"', ...args], Buffer.from("A"), options, overrides);
  assert.deepEqual(result, { exitCode: 0, stdout: Buffer.from((colored ? red("41") : "41") + "\n").toString("hex"), stderr: "" });
});

test("color disabled strips units without validating their conditions", async () => {
  const result = await run(["--color=never", "-e", '1/1 "%02x_L[red:invalid@range]\\n"'], Buffer.from("A"), options);
  assert.deepEqual(result, { exitCode: 0, stdout: Buffer.from("41\n").toString("hex"), stderr: "" });
});

test("color format files and cumulative offsets after skip", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/format", Buffer.from('1/1 "%02x_L[red@1]\\n"'));
  await writeFuseFile(fs, "/input", Buffer.from("AB"));
  const result = await run(["-f", "/format", "--color=always", "-s1", "/input"], undefined, options, { fs });
  assert.deepEqual(result, { exitCode: 0, stdout: Buffer.from(red("42") + "\n").toString("hex"), stderr: "" });
});

for (const args of [["--color="], ["--color=sometimes"], ["-Lalways", "-e", '1/1 "%x_L[red@2-1]"'], ["-Lalways", "-e", '1/1 "%x_L[red:AB]"'], ["-e", '1/1 "%x_L[red"']]) {
  test(`invalid color arguments fail: ${args.join(" ")}`, async () => {
    const result = await run(args, Buffer.from("A"), options);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
  });
}

test("large offset ranges are bounded without expanding one condition per byte", async () => {
  const result = await run(["-Lalways", "-e", '1/1 "%02x_L[red@0-9007199254740990]\\n"'], Buffer.from("A"), { ...options, limits: { maxWork: 1000, maxBufferedBytes: 4096 } });
  assert.deepEqual(result, { exitCode: 0, stdout: Buffer.from(red("41") + "\n").toString("hex"), stderr: "" });
});

test("ANSI bytes count against the output limit", async () => {
  const result = await run(["-Lalways", "-e", '1/1 "%02x_L[red]\\n"'], Buffer.from("A"), { ...options, limits: { maxOutputBytes: 3 } });
  assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: Buffer.from("hexdump: output bytes limit exceeded\n").toString("hex") });
});
