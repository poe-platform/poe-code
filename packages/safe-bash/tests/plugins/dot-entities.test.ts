import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDotCommand, type DotLimits } from "../../src/commands/dot/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled dot bounds malformed entity searches and retains byte/work caps", async () => {
  const label = "&".repeat(32);
  const source = `digraph { a [label=<${label}>] }`;
  const cases: [Partial<DotLimits>, string][] = [
    [{}, ""],
    [{ maxInputBytes: source.length - 1 }, "EFBIG"],
    [{ maxLayoutCost: 0 }, "graph layout cost limit exceeded"],
    [{ maxOutputBytes: 1 }, "output byte limit exceeded"]
  ];
  for (const [limits, error] of cases) {
    let stdout = "", stderr = "", scanned = 0;
    const indexOf = String.prototype.indexOf;
    String.prototype.indexOf = function (value: string, start = 0) {
      const end = indexOf.call(this, value, start);
      if (this === label && value === ";") scanned += (end < 0 ? label.length : end + 1) - start;
      return end;
    };
    let result;
    try {
      const execution = createDotCommand({ limits }).execute({
        command: "dot", args: createCommandArguments(["-Tsvg"]).args,
        cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
        signal: new AbortController().signal, stdin: toByteSource(source),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      if (error === "EFBIG") {
        await assert.rejects(Promise.resolve(execution), { code: "EFBIG" });
        assert.equal(stdout, "");
        assert.equal(stderr, "dot: EFBIG: command input byte limit exceeded\n");
        assert.equal(scanned, 0);
        continue;
      }
      result = await execution;
    } finally {
      String.prototype.indexOf = indexOf;
    }
    assert.equal(result.exitCode, error ? 1 : 0, stderr);
    assert.equal(stderr, error ? `dot: ${error}\n` : "");
    assert.ok(scanned <= label.length * 8, `Repeated suffix searches scanned ${scanned} code units`);
    if (error) assert.equal(stdout, "");
    else assert.ok(stdout.includes(`>${"&amp;".repeat(32)}</text>`));
  }
});
