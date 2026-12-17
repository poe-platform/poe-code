import assert from "node:assert/strict";
import { test } from "node:test";
import { gnuInformationSync } from "./gnu-information.js";

// GNU coreutils 9.4 tac uses getopt_long: unique prefixes, required option
// arguments, and POSIXLY_CORRECT's first-operand boundary apply to help too.
test("tac information accepts unique prefixes and preceding options", () => {
  for (const option of ["--help", "--version"]) {
    const expected = gnuInformationSync("tac", [option]);
    assert.ok(expected);
    for (const prefix of [option.slice(0, 3), option.slice(0, -2), option]) {
      for (const preceding of [[], ["--bef"], ["--reg"], ["--sep", ":"], ["--sep=:"], ["-bs", ":"]]) {
        assert.equal(gnuInformationSync("tac", [...preceding, prefix]), expected);
      }
    }
    for (const preceding of [["--"], ["--sep"], ["-s"], ["--unknown"], ["--bef=yes"]]) {
      assert.equal(gnuInformationSync("tac", [...preceding, option]), undefined);
    }
    assert.equal(gnuInformationSync("tac", ["--sep", "--help", option]), expected);
    assert.equal(gnuInformationSync("tac", [`${option}=yes`]), undefined);
  }
});

test("tac information respects POSIX operands and the option terminator", () => {
  for (const option of ["--help", "--he", "--version", "--ver"]) {
    const expected = gnuInformationSync("tac", [option]);
    assert.ok(expected);
    for (const operand of ["file", "-"]) {
      assert.equal(gnuInformationSync("tac", [operand, option], false, true), undefined);
      assert.equal(gnuInformationSync("tac", [operand, option]), expected);
      assert.equal(gnuInformationSync("tac", ["--", operand, option]), undefined);
    }
    assert.equal(gnuInformationSync("tac", ["--bef", option, "file"], false, true), expected);
  }
});
