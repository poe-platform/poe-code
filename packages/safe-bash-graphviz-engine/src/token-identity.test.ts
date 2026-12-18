import { expect, test } from "vitest";
import { parseDot } from "@poe-code/graphviz-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { layoutCommand } from "./index.js";

test("dot command preserves literal and HTML labels in canonical and SVG output", async () => {
  const source = 'digraph{"<node>"[label="<B>Hello</B>"];b[label=<<B>Hello</B>>]}';
  for (const format of ["canon", "dot", "svg"]) {
    let stdout = "";
    let stderr = "";
    const result = await layoutCommand("dot", {}).execute({
      command: "dot",
      args: createCommandArguments([`-T${format}`]).args,
      cwd: "/",
      env: {},
      fs: createMemoryFuseFileSystem(),
      stdin: toByteSource(source),
      stdout: {
        async write(bytes) {
          stdout += new TextDecoder().decode(bytes);
        }
      },
      stderr: {
        async write(bytes) {
          stderr += new TextDecoder().decode(bytes);
        }
      },
      signal: new AbortController().signal
    });
    expect(result.exitCode, stderr).toBe(0);
    if (format !== "svg") {
      expect(() => parseDot(stdout)).not.toThrow();
      if (format === "canon") expect(parseDot(stdout)).toEqual(parseDot(source));
      expect(stdout).toContain('"label"="<B>Hello</B>"');
      expect(stdout).toContain('"label"=<<B>Hello</B>>');
    } else {
      expect(stdout).toContain("&lt;B&gt;Hello&lt;/B&gt;</text>");
      expect(stdout).toContain('font-weight="bold"');
    }
  }
});
