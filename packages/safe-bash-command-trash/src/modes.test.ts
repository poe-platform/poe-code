import assert from "node:assert/strict";
import test from "node:test";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createTrashCommand } from "./index.js";

// Recorded trash-cli 0.26.9.29 behavior: the last mode wins, even within a group.
const cases = [
  { flags: [], mode: "normal" },
  { flags: ["-f"], mode: "force" },
  { flags: ["--force"], mode: "force" },
  { flags: ["-i"], mode: "interactive" },
  { flags: ["--interactive"], mode: "interactive" },
  { flags: ["-i", "-f"], mode: "force" },
  { flags: ["-f", "-i"], mode: "interactive" },
  { flags: ["-if"], mode: "force" },
  { flags: ["-fi"], mode: "interactive" },
  { flags: ["--interactive", "--force"], mode: "force" },
  { flags: ["--force", "--interactive"], mode: "interactive" },
  { flags: ["-fif"], mode: "force" },
  { flags: ["-ifi"], mode: "interactive" },
];

for (const name of ["trash-put", "trash"]) {
  for (const { flags, mode } of cases) {
    for (const exists of [true, false]) {
      test(`${name} ${flags.join(" ")} with ${exists ? "existing" : "missing"} operand`, async () => {
        const files = new Set(exists ? ["/work/item"] : []);
        let stdout = "", stderr = "";
        const result = await createTrashCommand({ backend: {
          async put(path) {
            if (!files.delete(path)) throw Object.assign(new Error("missing"), { code: "ENOENT" });
          },
          async list() { assert.fail("unexpected list"); },
          async restore() { assert.fail("unexpected restore"); },
        } }, name).execute({
          command: name, args: [...flags, "item"], cwd: "/work", env: {},
          fs: {} as CommandContext["fs"], stdin: toByteSource(exists ? "n\n" : "y\n"),
          signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        const failed = !exists && mode !== "force";
        assert.equal(result.exitCode, failed ? 74 : 0);
        assert.equal(stderr.length > 0, failed);
        assert.equal(stdout, mode === "interactive" ? `${name}: trash 'item'? ` : "");
        assert.deepEqual([...files], exists && mode === "interactive" ? ["/work/item"] : []);
      });
    }
  }
}
