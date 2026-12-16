import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createCsvkitCommands, type CsvkitCommandsOptions } from "./command.js";
import { run, defaultLimits } from "./engine.js";
import { utf8Codec } from "./codecs/utf8.js";

async function invoke(command: string, args: string[], input: string, options: CsvkitCommandsOptions = {}) {
  const definition = createCsvkitCommands(options).find(item => item.name === command)!;
  const values = createCommandArguments(args);
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  const result = await definition.execute({
    command, args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
  return { status: result.exitCode, stdout, stderr };
}

// Agate 1.14.2 warning text, with deployment-independent module paths.
const sniffWarning = "agate/table/from_csv.py:83: RuntimeWarning: Error sniffing CSV dialect: Could not determine delimiter\n  kwargs['dialect'] = csv.Sniffer().sniff(sample)\n";
const columnWarnings = 'agate/utils.py:288: DuplicateColumnWarning: Column name "a" already exists in Table. Column will be renamed to "a_2".\n  warn_duplicate_column(new_value, final_value)\nagate/utils.py:272: UnnamedColumnWarning: Column 2 has no name. Using "c".\n  warn_unnamed_column(i, new_value)\n';

test("shell defaults emit column warnings and continue producing the table", async () => {
  expect(await invoke("in2csv", ["-f", "csv", "-I", "-y", "-1"], "a,a,\nx,y,z\n")).toEqual({
    status: 0, stdout: "a,a_2,c\nx,y,z\n", stderr: columnWarnings
  });
});

test("shell defaults report sniff failure and use the default dialect", async () => {
  expect(await invoke("in2csv", ["-f", "csv", "-I", "-y", "5"], "é;é\nx;y\n")).toEqual({
    status: 0, stdout: "é;é\nx;y\n", stderr: sniffWarning
  });
});

test("warning suppression remains an explicit caller choice", async () => {
  expect(await invoke("in2csv", ["-f", "csv", "-I", "-y", "1"], "a,a,\nx,y,z\n", {
    sniffing: { suppressWarnings: true }, columnWarnings: { suppressWarnings: true }
  })).toEqual({ status: 0, stdout: "a,a_2,c\nx,y,z\n", stderr: "" });
});

test("shell verbose errors preserve application status while successful and parser paths still work", async () => {
  expect(await invoke("csvcut", ["-v", "missing.csv"], "")).toEqual({
    status: 1, stdout: "", stderr: "Traceback (most recent call last):\nFileNotFoundError: [Errno 2] No such file or directory: 'missing.csv'\n"
  });
  expect(await invoke("csvcut", ["-v", "-c", "1"], "a\nx\n")).toEqual({ status: 0, stdout: "a\nx\n", stderr: "" });
  const parser = await invoke("csvcut", ["-v", "--unknown"], "");
  expect(parser.status).toBe(2);
  expect(parser.stdout).toBe("");
  expect(parser.stderr).not.toContain("Traceback");
});

test("warning output still obeys the configured byte budget", async () => {
  expect(await invoke("in2csv", ["-f", "csv", "-I", "-y", "-1"], "a,a,\nx,y,z\n", {
    limits: { maxOutputBytes: 1 }
  })).toEqual({ status: 78, stdout: "", stderr: "" });
});

test("SDK warnings do not require deployment provenance", async () => {
  let stdout = "", stderr = "";
  const cleanups: (() => Promise<void>)[] = [];
  try {
    const status = await run({ command: "in2csv", settings: { filetype: "csv", no_inference: true, sniff_limit: -1 } }, {
      cwd: "/", env: {}, limits: defaultLimits, signal: new AbortController().signal,
      fs: { async readFile() { throw new Error("unexpected read"); }, async writeFile() { throw new Error("unexpected write"); } },
      stdin: toByteSource("a,a,\nx,y,z\n"), stdinIsDefault: false,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      terminal: { stdinIsTTY: false, stdoutIsTTY: false, stderrIsTTY: false, columns: 80, lines: 24 },
      codecs: [utf8Codec], compression: [], databases: [],
      locale: { profile: "C", timezone: "UTC", formatNumber() { throw new Error("unexpected locale"); } },
      clock: { now: () => 0 }, registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: "a,a_2,c\nx,y,z\n", stderr: columnWarnings });
  } finally { await Promise.all(cleanups.map(cleanup => cleanup())); }
});
