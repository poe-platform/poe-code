import {expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";

const encode = (text: string) => new TextEncoder().encode(text);
const cases = [
  {name: "conflicting", text: "[x]\n\n[x]: /a\n[x]: /b\n", conflict: true},
  {name: "unused", text: "body\n\n[x]: /a\n[x]: /b\n", conflict: true},
  {name: "case-folded", text: "[x]\n\n[x]: /a\n[X]: /b\n", conflict: true},
  {name: "whitespace-folded", text: "[a b]\n\n[a b]: /a\n[a   b]: /b\n", conflict: true},
  {name: "title conflict", text: '[x]\n\n[x]: /a "one"\n[x]: /a "two"\n', conflict: true},
  {name: "identical", text: "[x]\n\n[x]: /a\n[x]: /a\n", conflict: false},
  {name: "single", text: "[x]\n\n[x]: /a\n", conflict: false},
  {name: "distinct", text: "[x]\n\n[x]: /a\n[y]: /b\n", conflict: false},
  {name: "decoded targets", text: "[x]\n\n[x]: /a&amp;b\n[x]: /a&b\n", conflict: false},
  {name: "decoded titles", text: '[x]\n\n[x]: /a "a&amp;b"\n[x]: /a "a&b"\n', conflict: false}
];

it.each(cases.flatMap(sample => ["markdown", "commonmark", "gfm"].map(from => ({...sample, from}))))(
  "reports $name references only for Markdown ($from), before SDK or CLI publication", async ({text, conflict, from}) => {
    const warning = conflict && from === "markdown", inputs = [{bytes: encode(text), source: "input.md"}];
    const options = {from, to: "html5", wrap: "none" as const};
    const allowed = await convert(inputs, options, {});
    expect(allowed.diagnostics).toHaveLength(warning ? 1 : 0);
    if (warning) expect(allowed.diagnostics[0]).toMatchObject({message: `Duplicate link reference '${text.split("\n")[3]!.split(":")[0]}' at line 4 column 1`, location: "input.md:4:1"});
    if (conflict && !text.startsWith("body")) expect(allowed).toMatchObject({text: expect.stringContaining(text.includes('"two"') ? `title="${from === "markdown" ? "two" : "one"}"` : `href="/${from === "markdown" ? "b" : "a"}"`)});
    for (const failIfWarnings of [false, true]) {
      const rejected = warning && failIfWarnings;
      const resident = convert(inputs, {...options, failIfWarnings}, {});
      if (rejected) await expect(resident).rejects.toMatchObject({code: "E_WARNINGS"});
      else expect(await resident).toEqual(allowed);

      const fs = createMemoryFuseFileSystem(), write = vi.fn(), close = vi.fn();
      const retained = convertToOutput(inputs, {...options, failIfWarnings}, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {write, close, async abort() {}}});
      if (rejected) {
        await expect(retained).rejects.toMatchObject({code: "E_WARNINGS"});
        expect(write).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled();
      } else {
        expect((await retained).diagnostics).toEqual(allowed.diagnostics);
        expect(write.mock.calls.map(([bytes]) => new TextDecoder().decode(bytes)).join("")).toBe(allowed.kind === "text" ? allowed.text : undefined);
        expect(close).toHaveBeenCalledOnce();
      }
      expect(await readFuseDirectory(fs, "/")).toEqual([]);

      let stdout = "", stderr = "";
      const result = await createPandocCommand().execute({command: "pandoc", args: ["-f", from, "-t", "html5", "--wrap=none", ...(failIfWarnings ? ["--fail-if-warnings"] : [])],
        cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {yield encode(text);})(),
        stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      expect(result.exitCode, stderr).toBe(rejected ? 3 : 0);
      expect(stdout).toBe(rejected ? "" : allowed.kind === "text" ? allowed.text : undefined);
      expect(stderr).toBe(warning ? `[WARNING] ${allowed.diagnostics[0]!.message}\n${rejected ? "Failing because there were warnings.\n" : ""}` : "");
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    }
  }
);

it("preserves an existing output file when duplicate references reject publication", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/output.html", encode("keep"));
  const result = await createPandocCommand().execute({command: "pandoc", args: ["-f", "markdown", "-t", "html5", "--fail-if-warnings", "-o", "/output.html"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {yield encode(cases[0]!.text);})(),
    stdout: {write: vi.fn()}, stderr: {write: vi.fn()}});
  expect(result.exitCode).toBe(3); expect(await readFuseFile(fs, "/output.html")).toEqual(encode("keep"));
  expect(await readFuseDirectory(fs, "/")).toHaveLength(1);
});

it("prints every conflicting definition warning before failing the CLI", async () => {
  let stderr = "";
  const result = await createPandocCommand().execute({command: "pandoc", args: ["-f", "markdown", "-t", "html5", "--fail-if-warnings"],
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: (async function* () {yield encode("[x]: /a\n[x]: /b\n[x]: /c\n");})(),
    stdout: {write: vi.fn()}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  expect(result.exitCode).toBe(3);
  expect(stderr).toBe("[WARNING] Duplicate link reference '[x]' at line 2 column 1\n[WARNING] Duplicate link reference '[x]' at line 3 column 1\nFailing because there were warnings.\n");
});

it.each([false, true])("keeps reference diagnostic origins across operands, file scope=%s", async fileScope => {
  const inputs = [{bytes: encode("first"), source: "first.md"}, {bytes: encode(cases[0]!.text), source: "second.md"}];
  const options = {from: "markdown", to: "html5", fileScope};
  const expected = await convert(inputs, options, {}), fs = createMemoryFuseFileSystem();
  const actual = await convertToOutput(inputs, options, {workingFiles: {fs, directory: "/"}, output: {write: vi.fn(), close: vi.fn(), abort: vi.fn()}});
  expect(expected.diagnostics[0]).toMatchObject({location: "second.md:4:1"});
  expect(actual.diagnostics).toEqual(expected.diagnostics);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it.each(["diagnostics", "references"] as const)("enforces the %s budget before publishing duplicate references", async budget => {
  const inputs = [{bytes: encode(cases[0]!.text)}], options = {from: "markdown", to: "html5"};
  const limits = {[budget]: 0}, fs = createMemoryFuseFileSystem(), write = vi.fn(), close = vi.fn();
  await expect(convert(inputs, options, {limits})).rejects.toMatchObject({code: "E_LIMIT"});
  await expect(convertToOutput(inputs, options, {limits, workingFiles: {fs, directory: "/"}, output: {write, close, abort: vi.fn()}})).rejects.toMatchObject({code: "E_LIMIT"});
  expect(write).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled(); expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("compares decoded reference values across storage pages without materializing them", async () => {
  const target = "/" + "a".repeat(4095), title = "b".repeat(4095);
  const inputs = [{bytes: encode(`[x]\n\n[x]: ${target}&amp;c "${title}&amp;c"\n[x]: ${target}&c "${title}&c"\n`)}];
  const options = {from: "markdown", to: "html5", failIfWarnings: true}, fs = createMemoryFuseFileSystem();
  expect((await convert(inputs, options, {})).diagnostics).toEqual([]);
  expect((await convertToOutput(inputs, options, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {write: vi.fn(), close: vi.fn(), abort: vi.fn()}})).diagnostics).toEqual([]);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
