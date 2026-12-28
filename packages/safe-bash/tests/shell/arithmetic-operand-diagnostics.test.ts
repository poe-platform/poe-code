import assert from "node:assert/strict";
import test from "node:test";
import { printfCommand } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 diagnostics and effects; no host shell is needed in CI.
for (const [expression, token, value, finalV = "5"] of [
  ["1 + * 2", "* 2", ""],
  ["1 + / 2", "/ 2", ""],
  ["1 + << 2", "<< 2", ""],
  ["v **= 2", "= 2", ""],
  ["v ** 2", "", "25"],
  ["v *= 2", "", "10", "10"],
  ["09", "09", ""],
  ["2#2", "2#2", ""],
  ["1 +", "+", ""],
  ["v **=", "=", ""],
  ["1 + *", "*", ""],
  ["v++, 1 + * 2", "* 2", "", "6"],
] as const) {
  for (const [route, body] of [
    ["expansion", `printf '%s\\n' "$(( ${expression}))"`],
    ["command", `(( ${expression} ))`],
    ["let", `let '${expression}'`],
    ["integer assignment", `declare -i n; n='${expression}'; printf '%s\\n' "$n"`],
  ] as const) {
    test(`arithmetic operand diagnostic in ${route}: ${expression}`, async context => {
      const { shell } = setup();
      context.after(() => shell.dispose());
      shell.commands.register(printfCommand);
      const source = `v=5; trap 'printf "state:%s:%s\\n" "$?" "$v"' EXIT; ${body}`;
      const exitCode = token ? 1 : 0;
      const stdout = (value && (route === "expansion" || route === "integer assignment") ? `${value}\n` : "")
        + `state:${exitCode}:${finalV}\n`;
      // Exercise both initial parsing and cached failures without replaying writes.
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = await shell.exec(source);
        assert.equal(result.stdout, stdout);
        assert.equal(result.exitCode, exitCode);
        if (token) {
          const invalidNumeral = expression === "09" || expression === "2#2";
          const reason = invalidNumeral ? "value too great for base" : "syntax error: operand expected";
          const trailingSpace = route === "command" && !invalidNumeral ? " " : "";
          assert.ok(result.stderr.endsWith(`${reason} (error token is "${token}${trailingSpace}")\n`), result.stderr);
        } else assert.equal(result.stderr, "");
      }
    });
  }
}
