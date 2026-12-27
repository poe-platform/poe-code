import assert from "node:assert/strict";
import test from "node:test";
import { textCommands } from "../../src/commands/text.js";
import { toByteSource } from "../../src/contracts/index.js";
import { chunks, run } from "./helpers.js";

for (const fields of ["2", "1,3"]) {
  test(`cut preserves records without separators before and after selected fields (${fields})`, async () => {
    const input = Buffer.from("plain\n\na\tb\tc\nlast\n\tx\t\nno-final-newline");
    const expected = fields === "2" ? "plain\n\nb\nlast\nx\nno-final-newline\n" : "plain\n\na\tc\nlast\n\t\nno-final-newline\n";
    for (const width of [0, 1, 7, 19, 65536]) {
      const result = await run("cut", ["-f", fields], {
        commands: textCommands(), stdin: width === 0 ? toByteSource(input) : chunks(input, width),
      });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected);
    }
  });
}
