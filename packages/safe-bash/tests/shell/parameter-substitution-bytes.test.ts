import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { arraysExtension } from "../../src/shell/extensions/arrays/index.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2 byte output; unmatched bytes must never be decoded.
for (const locale of ["C", "C.UTF-8"]) {
  for (const [operation, expected] of [
    ["//X/Y", "41ff42"],
    ["/*/&", "41ff42"],
    ["/*/", ""],
    ["/A/Z", "5aff42"],
    ["//A/Z", "5aff42"],
    ["/#A/Z", "5aff42"],
    ["/%B/Z", "41ff5a"],
    ["//[AB]/Z", "5aff5a"],
    ["//?/[&]", "5b415d5bff5d5b425d"],
    ["///Z", "41ff42"],
    ["/#/Z", "5a41ff42"],
    ["/%/Z", "41ff425a"],
  ] as const) {
    test(`parameter substitution preserves bytes (${locale}, ${operation})`, async context => {
      const { shell } = setup({ env: { LC_ALL: locale } });
      context.after(() => shell.dispose());
      for (const command of basicCommands()) shell.commands.register(command);
      const result = await shell.exec(`v=$'A\\xffB'; for i in 1 2; do printf '%s' "\${v${operation}}"; done`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), expected.repeat(2));
    });
  }
}

for (const [locale, operation, expected] of [
  ["C.UTF-8", "/B/Z", "c3a9fff09f99825a80e282"],
  ["C.UTF-8", "//é/Z", "5afff09f99824280e282"],
  ["C.UTF-8", "//�/Z", "c3a9fff09f99824280e282"],
  ["C.UTF-8", "/🙂/&", "c3a9fff09f99824280e282"],
  ["C", "//é/Z", "5afff09f99824280e282"],
  ["C", "//?/&", "c3a9fff09f99824280e282"],
] as const) {
  test(`parameter substitution keeps mixed character byte offsets (${locale}, ${operation})`, async context => {
    const { shell } = setup({ env: { LC_ALL: locale } });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.commands.register(command);
    const result = await shell.exec(`v=$'é\\xff🙂B\\x80\\xe2\\x82'; result="\${v${operation}}"; printf '%s' "$result"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), expected);
  });
}

test("parameter substitution retains array and positional argument bytes", async context => {
  const { shell } = setup({ env: { LC_ALL: "C" }, extensions: [arraysExtension()] });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.commands.register(command);
  const result = await shell.exec("a=($'A\\xffB' $'C\\x80D'); printf '%s' \"${a[@]//[AC]/Z}\"; set -- \"${a[@]}\"; printf '%s' \"${@//[AC]/Z}\"");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), "5aff425a8044".repeat(2));
});
