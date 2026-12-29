import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createCsvkitCommand, type CsvkitCommandsOptions } from "./command.js";
import reference from "./fixtures/month-names.json" with { type: "json" };

async function invoke(name: string, args: string[], input: string, chunkSize: number, options: CsvkitCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  const values = createCommandArguments(args);
  const bytes = new TextEncoder().encode(input);
  let stdout = "", stderr = "";
  try {
    const result = await createCsvkitCommand({ ...options, name }).execute({
      command: name, args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () {
        for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
      })(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

// Recorded with csvkit 2.2.0 / Agate 1.14.2 / parsedatetime 2.6.
for (const chunkSize of [1, 3, 4096]) {
  test.each(reference)(`month names match native $label with ${chunkSize}-byte input chunks`, async item => {
    for (const [name, args] of [
      ["csvsort", ["-c", "month"]],
      ["csvjson", []],
      ["csvstat", ["--type", "-c", "month"]],
      ["csvsql", ["--tables", "sample", "--query", "select month from sample order by month"]]
    ] as const) {
      expect(await invoke(name, ["-y", "0", ...item.flags, ...args, "-"], item.stdin, chunkSize))
        .toEqual({ exitCode: 0, stdout: item[name], stderr: "" });
    }
  });
}

test("month inference retains the input byte limit", async () => {
  const result = await invoke("csvsort", ["-y", "0", "-c", "month", "-"], "month\nDec\nJan\nFeb\n", 1,
    { limits: { maxInputBytes: 10 } });
  expect(result.exitCode).toBe(78);
  expect(result.stderr).toContain("input byte budget exceeded");
});
