import assert from "node:assert/strict";
import { test } from "node:test";
import { gnuInformationSync } from "./gnu-information.js";

// GNU coreutils 9.5 unexpand.c uses getopt_long with short options
// "at:0123456789,": unique information prefixes and legacy digits can mix.
for (const [prefix, option] of [["--he", "--help"], ["--vers", "--version"]] as const) {
  test(`unexpand accepts ${prefix} and preceding legacy options`, () => {
    const expected = gnuInformationSync("unexpand", [option]);
    assert.ok(expected);
    for (const spelling of [prefix, option]) {
      for (const preceding of [[], ["-4"], ["-4,8"], ["-4a", "-8"], ["--al"], ["--tab=4"], ["-t", "4"], ["--first"]]) {
        assert.equal(gnuInformationSync("unexpand", [...preceding, spelling]), expected,
          JSON.stringify([...preceding, spelling]));
      }
    }
  });
}

test("unexpand information preserves option arguments and invalid-option boundaries", () => {
  for (const option of ["--help", "--he", "--version", "--vers"]) {
    for (const preceding of [["--"], ["-t"], ["--tab"], ["-4x"], ["--unknown"], ["--all=yes"]]) {
      assert.equal(gnuInformationSync("unexpand", [...preceding, option]), undefined);
    }
    assert.equal(gnuInformationSync("unexpand", [`${option}=yes`]), undefined);
  }
  assert.equal(gnuInformationSync("unexpand", ["--vers", "--unknown"]),
    "unexpand (safe-bash virtual implementation)\n");
});

test("unexpand accepts legacy tab stops before full help", () => {
  assert.equal(gnuInformationSync("unexpand", ["-4", "--help"]),
    gnuInformationSync("unexpand", ["--help"]));
});
