import { expect, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import * as node from "safe-bash-command-node";
import { createSvgoCommand } from "./index.js";

// Recorded SVGO 4.0.0 control, identical for each separate input operand.
vi.mock("safe-bash-command-node", { spy: true });

const source = '<svg><!-- remove --><circle r="4"/></svg>';
const expected = '<svg><circle r="4"/></svg>';

test.each([1, 2, 4])("initializes one optimizer runtime for %i unconfigured inputs", async count => {
  const createNode = vi.mocked(node.createNodeCommand);
  const fs = createMemoryFuseFileSystem();
  try {
    for (let i = 0; i < count; i++) await writeFuseFile(fs, `/${i}.svg`, new TextEncoder().encode(source));
    let stderr = "";
    const result = await createSvgoCommand().execute({
      command: "svgo", args: ["-q", ...Array.from({ length: count }, (_, i) => `${i}.svg`)],
      fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    for (let i = 0; i < count; i++) expect(new TextDecoder().decode(await readFuseFile(fs, `/${i}.svg`))).toBe(expected);
    expect(createNode).toHaveBeenCalledTimes(1);
  } finally { createNode.mockClear(); await fs.destroy(); }
});
