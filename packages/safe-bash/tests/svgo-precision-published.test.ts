import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSvgoCommand } from "../src/commands/svgo/index.js";

const source = '<svg><path d="M1.23456 5.67891L9.87654 3.45678"/></svg>';

// Recorded SVGO 4.0.0 CLI results: precision uses a decimal integer prefix.
for (const [precision, expected] of [
  ["1e1", '<svg><path d="M1.2 5.7 10 3.5"/></svg>'],
  ["1.5", '<svg><path d="M1.2 5.7 10 3.5"/></svg>'],
  ["1", '<svg><path d="M1.2 5.7 10 3.5"/></svg>'],
  ["01", '<svg><path d="M1.2 5.7 10 3.5"/></svg>'],
  ["1e0", '<svg><path d="M1.2 5.7 10 3.5"/></svg>'],
  ["0", '<svg><path d="m1 6 9-3"/></svg>']
] as const) {
  test(`bundled svgo matches recorded precision ${precision}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "";
    try {
      const result = await createSvgoCommand().execute({
        command: "svgo", args: createCommandArguments(["-q", "--precision", precision, "-s", source]).args,
        fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
    } finally { await fs.destroy(); }
  });
}

test("bundled svgo preserves diagnostics for precision without a numeric prefix", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const precision of ["bad", "", ".5"]) {
      let stdout = "", stderr = "";
      const result = await createSvgoCommand().execute({
        command: "svgo", args: createCommandArguments(["-q", "--precision", precision, "-s", source]).args,
        fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.deepEqual({ ...result, stdout, stderr }, {
        exitCode: 1, stdout: "", stderr: "svgo: invalid --precision\n"
      }, precision);
    }
  } finally { await fs.destroy(); }
});
