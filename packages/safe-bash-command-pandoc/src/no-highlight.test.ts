import {expect, it} from "vitest";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createPandocCommand} from "./command.js";
import {createStandalonePandocCommand} from "./safe-bash.js";
import {convert, convertToOutput} from "./engine.js";
import {parseConversionArgs} from "./cli.js";

// Recorded Pandoc 3.15 output; no native reference process is needed.
const input = "```js\nconst x = '<&>';\n```\n";
const expected = '<pre class="js"><code>const x = &#39;&lt;&amp;&gt;&#39;;</code></pre>\n';
const warning = "[WARNING] Deprecated: --no-highlight. Use --syntax-highlighting=none instead.\n";

it.each(["--no-highlight", "--syntax-highlighting=none"])("disables highlighting through the public command with %s", async flag => {
  let stdout = "", stderr = "";
  const result = await createPandocCommand().execute({
    command: "pandoc", args: ["-f", "markdown", "-t", "html", flag],
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: (async function* () {yield new TextEncoder().encode(input);})(),
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  expect({status: result.exitCode, stdout, stderr}).toEqual({status: 0, stdout: expected, stderr: flag === "--no-highlight" ? warning : ""});
});

it("emits the deprecation warning through the standalone command", async () => {
  let stdout = "", stderr = "";
  const result = await createStandalonePandocCommand().execute({
    args: ["-f", "markdown", "-t", "html", "--no-highlight"],
    signal: new AbortController().signal, stdin: [new TextEncoder().encode(input)],
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  expect({status: result.exitCode, stdout, stderr}).toEqual({status: 0, stdout: expected, stderr: warning});
});

it.each([false, true])("disables SDK highlighting and standalone styles (retained=%s)", async retained => {
  const inputs = [{bytes: new TextEncoder().encode(input)}];
  const options = {from: "markdown", to: "html", highlightStyle: "none", standalone: true};
  let output = "";
  if (retained) {
    await convertToOutput(inputs, options, {
      workingFiles: {fs: createMemoryFuseFileSystem(), directory: "/", cacheBytes: 16384},
      output: {async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}}
    });
  } else {
    output = (await convert(inputs, options, {}) as {text: string}).text;
  }
  expect(output).toContain(expected);
  expect(output).not.toContain("sourceCode");
  expect(output).not.toContain("code span.kw");
});

it("preserves option order and the end-of-options boundary", () => {
  const signal = new AbortController().signal;
  expect(parseConversionArgs(["--highlight-style=tango", "--no-highlight"], {}, signal).options.highlightStyle).toBe("none");
  expect(parseConversionArgs(["--no-highlight", "--syntax-highlighting", "tango"], {}, signal).options.highlightStyle).toBe("tango");
  const parsed = parseConversionArgs(["--", "--no-highlight"], {readFile: async () => new Uint8Array()}, signal);
  expect(parsed.warnings).toEqual([]);
  expect(parsed.options.highlightStyle).toBeUndefined();
  expect(parsed.operands?.[0]?.source).toBe("--no-highlight");
  expect(() => parseConversionArgs(["--no-highlight=false"], {}, signal)).toThrow("Unsupported option");
});
