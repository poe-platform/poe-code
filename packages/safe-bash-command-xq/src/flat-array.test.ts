import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createXqCommand } from "./index.js";

// Recorded Python xq 3.4.3 / xmltodict 0.13.0 / jq 1.7 outputs.
for (const [count, length, endpoints] of [
  [128, "<r>128</r>\n", "<r>0</r>\n<r>127</r>\n"],
  [2048, "<r>2048</r>\n", "<r>0</r>\n<r>2047</r>\n"],
] as const) {
  for (const kind of ["literal", "range"]) {
    const array = kind === "literal"
      ? `[${Array.from({ length: count }, (_, i) => i).join(",")}]`
      : `[range(0;${count})]`;
    for (const [operation, expected] of [["length", length], [".[0], .[-1]", endpoints]]) {
      test(`xq ${count}-member ${kind}: ${operation}`, async () => {
        const fs = createMemoryFuseFileSystem();
        let stdout = "", stderr = "";
        try {
          const result = await createXqCommand().execute({
            command: "xq", args: ["-x", `{"r": (${array} | ${operation})}`],
            cwd: "/", env: {}, fs, signal: new AbortController().signal,
            stdin: (async function* () { yield new TextEncoder().encode("<r/>"); })(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
        } finally { await fs.destroy(); }
      });
    }
  }
}
