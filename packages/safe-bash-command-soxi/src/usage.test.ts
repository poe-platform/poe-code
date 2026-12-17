import type { CommandContext } from "safe-bash-contracts";
import { expect, it } from "vitest";
import { createSoxiCommand } from "./index.js";

// SoX 14.4.2 src/sox.c: soxi(argc < 2) calls soxi_usage(0).
// Keep the package's compact help text for both implicit and explicit help.
it.each([{ args: [] }, { args: ["--help"] }, { args: ["-h"] }])("prints usage successfully for arguments $args without reading input", async ({ args }) => {
  let stdout = "", stderr = "";
  const context = {
    args,
    signal: new AbortController().signal,
    get fs() { throw new Error("Usage must not access files"); },
    get stdin() { throw new Error("Usage must not consume stdin"); },
    stdout: { write: async (bytes: Uint8Array) => { stdout += new TextDecoder().decode(bytes); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr += new TextDecoder().decode(bytes); } }
  } as unknown as CommandContext;

  const result = await createSoxiCommand().execute(context);
  expect({ ...result, stdout, stderr }).toEqual({
    exitCode: 0,
    stdout: "Usage: soxi [-V[level]] [-T] [-t|-r|-c|-s|-d|-D|-b|-B|-p|-e|-a] FILE...\n",
    stderr: ""
  });
});
