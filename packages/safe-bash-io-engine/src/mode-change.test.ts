import assert from "node:assert/strict";
import test from "node:test";
import { modeChange } from "./commands/mode-change.js";

for (const type of ["file", "directory"] as const) {
  for (const umask of [0, 0o022]) {
    test(`numeric mode clauses apply in order to a ${type} with umask ${umask.toString(8)}`, () => {
      for (const [text, initial, expected] of [
        ["+100,-010", 0o644, 0o744],
        ["u+x,=600", 0o644, 0o600],
        ["=600,u+x", 0o644, 0o700],
        ["+022,-010", 0o644, 0o666],
        ["-022,+010", 0o666, 0o654],
        ["u+x,=666", 0o644, 0o666],
        ["+6000,-4000", 0o755, 0o2755],
        ["-6000,u+x", 0o6644, 0o744],
        ["u+x,=600", 0o6644, 0o600],
        ["=600,u+x", 0o6644, 0o700],
        ["+100", 0o644, 0o744],
        ["-6000", 0o6755, 0o755],
        ["=755", 0o6755, 0o755],
        ["755", 0o6755, type === "directory" ? 0o6755 : 0o755],
        ["00755", 0o6755, 0o755],
        ["=r", 0o666, 0o444],
      ] as const) {
        const change = modeChange(text, umask);
        assert.equal(change({ mode: initial, type }), expected, text);
        assert.equal(change({ mode: initial, type }), expected, `${text} reused`);
      }
    });
  }
}

test("numeric mode clauses reject explicit who, out-of-range bits and bare numbers in lists", () => {
  for (const text of ["u+100", "77777", "u+x,+77777", "u+x,755", "755,u+x", "u+x,=888", "=600,", "+100-010"]) {
    assert.throws(() => modeChange(text, 0o022), { message: `invalid mode: '${text}'` });
  }
});
