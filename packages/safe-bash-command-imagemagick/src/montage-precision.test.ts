import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

  it.each([
    { precision: [], expected: "0.333333" },
    { precision: ["-precision", "3"], expected: "0.333" },
    { precision: ["-precision", "12"], expected: "0.333333333333" },
    { precision: ["-precision", "3", "-precision", "12"], expected: "0.333333333333" },
    { precision: ["-precision", "3", "+precision"], expected: "0.333" },
    { precision: ["-precision", "3", "-precision", "0"], expected: "0.333" },
    { precision: ["-precision", "3", "-precision", "-1"], expected: "0.333333" },
    { precision: ["-precision", "3.5"], expected: "0.333" }
  ])(`sync: formats montage numbers with $precision`, async ({ precision, expected }) => {

    const args = ["xc:red", "xc:blue", "-tile", "2x1", "-geometry", "+0+0", ...precision, "-format", "%w,%h:%[fx:1/3]\\n", "info:"];
    let stdout = "", stderr = "";
    let result;
    {
      result = runMontageCliSync(args, new Map());
      stdout = result.stdout;
      stderr = result.stderr;
    }
    expect({ ...result, stdout, stderr }).toEqual({ exitCode: 0, stdout: `2,1:${expected}\n`, stderr: "" });
  });

  it.each([undefined, "", "oops"])(`sync: rejects invalid montage precision %s`, async value => {
    const args = ["xc:red", "-precision", ...(value === undefined ? [] : [value, "info:"])];

    const result = runMontageCliSync(args, new Map());
    expect(result).toEqual({
      exitCode: 1, stdout: "", stderr: value === undefined
        ? "montage: missing argument for -precision\n"
        : `montage: invalid argument for option '-precision': ${value}\n`
    });
  });
