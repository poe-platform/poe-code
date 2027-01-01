import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { executionCommands } from "../../src/commands/execution.js";
import { setup } from "./helpers.js";

const exports = String.raw`RAW=$(printf '\377'); export RAW; export CONTINUATION=$(printf '\200') OVERLONG=$(printf '\300\200') MIXED=$(printf 'A\377\303\251\200') EMPTY='' ASCII=a UTF8='é😀' TEXT='�' SLOT=parent;`;
const print = 'printf "[%s][%s][%s][%s][%s][%s][%s][%s][%s]" "$RAW" "$CONTINUATION" "$OVERLONG" "$MIXED" "$EMPTY" "$ASCII" "$UTF8" "$TEXT" "$SLOT"';
// Recorded GNU xargs bytes, including genuine UTF-8 replacement-character text.
const middle = [93, 91, 128, 93, 91, 192, 128, 93, 91, 65, 255, 195, 169, 128, 93, 91, 93, 91, 97, 93, 91, 195, 169, 240, 159, 152, 128, 93, 91, 239, 191, 189, 93, 91];
const parent = [91, 255, ...middle, ...Buffer.from("parent"), 93];

for (const option of ["", "--process-slot-var=SLOT", "--process-slot-var SLOT", "--process-slot-var=RAW"]) {
  test(`xargs retains exported bytes in a shell child: ${option || "no slot"}`, async t => {
    const { shell, commands } = setup();
    t.after(() => shell.dispose());
    for (const command of basicCommands()) commands.register(command);
    for (const command of executionCommands(() => { throw new Error("expected shell invocation"); })) commands.register(command);
    const child = [91, option.endsWith("=RAW") ? 48 : 255, ...middle, ...Buffer.from(option.includes("SLOT") ? "0" : "parent"), 93];
    const result = await shell.exec(`${exports} xargs ${option} sh -c '${print}'; ${print}`, { stdin: "x\n" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual([...result.stdoutBytes], [...child, ...parent]);
  });
}
