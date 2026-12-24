import {expect, it} from "vitest";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createPandocCommand} from "./command.js";
import {createStandalonePandocCommand} from "./safe-bash.js";

async function run(args: string[], standalone = false) {
  let stdout = "", stderr = "";
  const command = standalone ? createStandalonePandocCommand() : createPandocCommand();
  const result = await command.execute({
    command: "pandoc", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    stdin: (async function* () {yield new TextEncoder().encode("text");})(),
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  return {...result, stdout, stderr};
}

it("matches the recorded Pandoc 3.15 unknown-reader result", async () => {
  expect(await run(["-f", "audit-no-such-reader", "-t", "plain"])).toEqual({
    exitCode: 21, stdout: "", stderr: "Unknown input format 'audit'\n"
  });
});

it("reports unknown readers through the standalone adapter", async () => {
  expect(await run(["--from=audit-no-such-reader", "--to=plain"], true)).toEqual({
    exitCode: 21, stdout: "", stderr: "Unknown input format 'audit'\n"
  });
});

it.each(["markdown+unknown", "markdown+", "markdown--smart"])("preserves extension validation for %s", async from => {
  const result = await run(["-f", from, "-t", "plain"]);
  expect(result).toMatchObject({exitCode: 2, stdout: ""});
  expect(result.stderr.startsWith("E_EXTENSION: Unsupported extension:")).toBe(true);
});

it("keeps unknown writers and invalid options distinct from unknown readers", async () => {
  expect(await run(["-f", "markdown", "-t", "unknown"])).toEqual({
    exitCode: 2, stdout: "", stderr: "E_FORMAT: Unsupported write format: unknown\n"
  });
  expect(await run(["-f", "markdown", "-t", "plain", "--columns=0"])).toEqual({
    exitCode: 6, stdout: "", stderr: "Argument of --columns must be a number greater than 0\n"
  });
});
