import {expect, it} from "vitest";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createPandocCommand} from "./command.js";
import {createStandalonePandocCommand} from "./safe-bash.js";

// Recorded with upstream Pandoc 3.15 WASM. Diagnostics retain SDK detail;
// the command contract matches the upstream status and empty stdout.
const malformed = {input: "{bad json", exitCode: 64, stdout: ""};

it.each([false, true])("returns the JSON reader status without publishing output (file: %s)", async file => {
  const fs = createMemoryFuseFileSystem(), encoder = new TextEncoder();
  await writeFuseFile(fs, "/input.json", encoder.encode(malformed.input));
  await writeFuseFile(fs, "/result", encoder.encode("existing output"));
  let stdout = "", stderr = "";
  const result = await createPandocCommand().execute({
    command: "pandoc", cwd: "/", env: {}, fs,
    args: ["-f", "json", "-t", "html", ...(file ? ["/input.json", "-o", "/result"] : [])],
    stdin: (async function* () {yield encoder.encode(malformed.input);})(),
    signal: new AbortController().signal,
    stdout: {async write(chunk) {stdout += new TextDecoder().decode(chunk);}},
    stderr: {async write(chunk) {stderr += new TextDecoder().decode(chunk);}}
  });
  expect({exitCode: result.exitCode, stdout}).toEqual({exitCode: malformed.exitCode, stdout: malformed.stdout});
  expect(stderr).toBe("E_AST: Expected JSON property\n");
  expect(new TextDecoder().decode(await readFuseFile(fs, "/result"))).toBe("existing output");
});

it("returns the same JSON status through the standalone command", async () => {
  let stdout = "";
  const result = await createStandalonePandocCommand().execute({
    args: ["-f", "json", "-t", "html"], stdin: [new TextEncoder().encode(malformed.input)],
    signal: new AbortController().signal,
    stdout: {async write(chunk) {stdout += new TextDecoder().decode(chunk);}},
    stderr: {async write() {}}
  });
  expect({exitCode: result.exitCode, stdout}).toEqual({exitCode: malformed.exitCode, stdout: malformed.stdout});
});

it.each([
  {args: ["-f", "rtf", "-t", "html"], input: "invalid rtf", exitCode: 4, code: "E_PARSE"},
  {args: ["-f", "json", "-t", "html", "--metadata-file", "/metadata.json"], input: '{"pandoc-api-version":[1,23,1,2],"meta":{},"blocks":[]}', exitCode: 4, code: "E_PARSE"},
  {args: ["-f", "json", "-t", "html", "--lua-filter", "/filter.lua"], input: '{"pandoc-api-version":[1,23,1,2],"meta":{},"blocks":[]}', exitCode: 4, code: "E_AST"},
  {args: ["-f", "json", "-t", "html", "--columns=0"], input: malformed.input, exitCode: 6, code: "Argument"},
  {args: ["-f", "json", "-t", "html"], input: malformed.input, exitCode: 7, code: "E_LIMIT", limits: {inputBytes: 1}}
])("preserves other parse and admission failures: $code", async ({args, input, exitCode, code, limits}) => {
  let stdout = "", stderr = "";
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/metadata.json", new TextEncoder().encode(malformed.input));
  await writeFuseFile(fs, "/filter.lua", new TextEncoder().encode("function Pandoc(doc) return 123 end"));
  const result = await createPandocCommand({limits}).execute({
    command: "pandoc", cwd: "/", env: {}, fs, args,
    stdin: (async function* () {yield new TextEncoder().encode(input);})(),
    signal: new AbortController().signal,
    stdout: {async write(chunk) {stdout += new TextDecoder().decode(chunk);}},
    stderr: {async write(chunk) {stderr += new TextDecoder().decode(chunk);}}
  });
  expect({exitCode: result.exitCode, stdout}).toEqual({exitCode, stdout: ""});
  expect(stderr.startsWith(code)).toBe(true);
});
