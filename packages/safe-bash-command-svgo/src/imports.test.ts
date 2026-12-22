import { expect, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";

vi.mock("safe-bash-graphviz-engine", () => {
  throw new Error("SVGO loaded the Graphviz layout and rendering entry");
});

test("standalone help loads only the common Graphviz helpers", async () => {
  const { createSvgoCommand } = await import("./index.js");
  const fs = createMemoryFuseFileSystem();
  let stdout = "";
  try {
    const result = await createSvgoCommand().execute({
      command: "svgo", args: ["--help"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write() { throw new Error("unexpected diagnostic"); } }
    });
    expect(result.exitCode).toBe(0);
    expect(stdout).toContain("Usage: svgo");
  } finally {
    await fs.destroy();
  }
});
