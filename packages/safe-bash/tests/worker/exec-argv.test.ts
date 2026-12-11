import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

test("timeout workers inherit supported flags from a module-input parent", () => {
  const entry = new URL("../../src/node.ts", import.meta.url);
  const output = execFileSync(process.execPath, [
    "--stack-trace-limit=42", "--input-type=module", "--import", "tsx", "-e", `
      import { Shell, agentCommands, createMemoryFuseFileSystem } from ${JSON.stringify(entry.href)};
      const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
      try {
        const result = await shell.exec("timeout 2 sh -c 'printf inherited; exit 9'");
        process.stdout.write(JSON.stringify({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }));
      } finally { await shell.dispose(); }
    `,
  ], { cwd: new URL("../../", import.meta.url), encoding: "utf8" });
  assert.deepEqual(JSON.parse(output), { exitCode: 9, stdout: "inherited", stderr: "" });
});
