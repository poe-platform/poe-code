import {expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {ExecutionContext} from "./execution.js";
import {createPandocCommand} from "./command.js";

// Recorded with native Pandoc 3.15, --wrap=none.
const cases = [
  {
    "name": "simple",
    "fromFormat": "markdown",
    "to": "plain",
    "input": "|a|b|\n|-|-|\n|1|2|\n",
    "expected": "  a   b\n  --- ---\n  1   2\n"
  },
  {
    "name": "simple",
    "fromFormat": "markdown",
    "to": "html5",
    "input": "|a|b|\n|-|-|\n|1|2|\n",
    "expected": "<table>\n<thead>\n<tr>\n<th>a</th>\n<th>b</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>1</td>\n<td>2</td>\n</tr>\n</tbody>\n</table>\n"
  },
  {
    "name": "wide",
    "fromFormat": "markdown",
    "to": "plain",
    "input": "|Product|Count|\n|-------|----:|\n|Coffee|12|\n|Tea|7|\n",
    "expected": "  Product     Count\n  --------- -------\n  Coffee         12\n  Tea             7\n"
  },
  {
    "name": "wide",
    "fromFormat": "markdown",
    "to": "html5",
    "input": "|Product|Count|\n|-------|----:|\n|Coffee|12|\n|Tea|7|\n",
    "expected": "<table>\n<thead>\n<tr>\n<th>Product</th>\n<th style=\"text-align: right;\">Count</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>Coffee</td>\n<td style=\"text-align: right;\">12</td>\n</tr>\n<tr>\n<td>Tea</td>\n<td style=\"text-align: right;\">7</td>\n</tr>\n</tbody>\n</table>\n"
  },
  {
    "name": "center",
    "fromFormat": "markdown",
    "to": "plain",
    "input": "|a|b|\n|:-:|:-:|\n|one|two|\n",
    "expected": "    a     b\n  ----- -----\n   one   two\n"
  },
  {
    "name": "center",
    "fromFormat": "markdown",
    "to": "html5",
    "input": "|a|b|\n|:-:|:-:|\n|one|two|\n",
    "expected": "<table>\n<thead>\n<tr>\n<th style=\"text-align: center;\">a</th>\n<th style=\"text-align: center;\">b</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td style=\"text-align: center;\">one</td>\n<td style=\"text-align: center;\">two</td>\n</tr>\n</tbody>\n</table>\n"
  },
  {
    "name": "unicode",
    "fromFormat": "markdown",
    "to": "plain",
    "input": "|名|é|\n|-|-|\n|中|🦊|\n",
    "expected": "  名   é\n  ---- ----\n  中   🦊\n"
  },
  {
    "name": "unicode",
    "fromFormat": "markdown",
    "to": "html5",
    "input": "|名|é|\n|-|-|\n|中|🦊|\n",
    "expected": "<table>\n<thead>\n<tr>\n<th>名</th>\n<th>é</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>中</td>\n<td>🦊</td>\n</tr>\n</tbody>\n</table>\n"
  },
  {
    "name": "inline",
    "fromFormat": "markdown",
    "to": "plain",
    "input": "|a|b|\n|-|-|\n|**one**|`two`|\n",
    "expected": "  a     b\n  ----- -----\n  one   two\n"
  },
  {
    "name": "inline",
    "fromFormat": "markdown",
    "to": "html5",
    "input": "|a|b|\n|-|-|\n|**one**|`two`|\n",
    "expected": "<table>\n<thead>\n<tr>\n<th>a</th>\n<th>b</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td><strong>one</strong></td>\n<td><code>two</code></td>\n</tr>\n</tbody>\n</table>\n"
  },
  {
    "name": "one-column",
    "fromFormat": "markdown",
    "to": "plain",
    "input": "|A|\n|-|\n|one|\n",
    "expected": "  A\n  -----\n  one\n"
  },
  {
    "name": "one-column",
    "fromFormat": "markdown",
    "to": "html5",
    "input": "|A|\n|-|\n|one|\n",
    "expected": "<table>\n<thead>\n<tr>\n<th>A</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>one</td>\n</tr>\n</tbody>\n</table>\n"
  },
  {
    "name": "header-only",
    "fromFormat": "markdown",
    "to": "plain",
    "input": "|a|b|\n|-|-|\n",
    "expected": "  a   b\n  --- ---\n"
  },
  {
    "name": "header-only",
    "fromFormat": "markdown",
    "to": "html5",
    "input": "|a|b|\n|-|-|\n",
    "expected": "<table>\n<thead>\n<tr>\n<th>a</th>\n<th>b</th>\n</tr>\n</thead>\n<tbody>\n</tbody>\n</table>\n"
  },
  {
    "name": "html",
    "fromFormat": "html",
    "to": "plain",
    "input": "<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>",
    "expected": "  a   b\n  --- ---\n  1   2\n"
  },
  {
    "name": "html",
    "fromFormat": "html",
    "to": "html5",
    "input": "<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>",
    "expected": "<table>\n<thead>\n<tr>\n<th>a</th>\n<th>b</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>1</td>\n<td>2</td>\n</tr>\n</tbody>\n</table>\n"
  },
  {
    "name": "csv",
    "fromFormat": "csv",
    "to": "plain",
    "input": "a,b\n1,2\n",
    "expected": "  a   b\n  --- ---\n  1   2\n"
  },
  {
    "name": "csv",
    "fromFormat": "csv",
    "to": "html5",
    "input": "a,b\n1,2\n",
    "expected": "<table>\n<thead>\n<tr>\n<th>a</th>\n<th>b</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>1</td>\n<td>2</td>\n</tr>\n</tbody>\n</table>\n"
  },
  {
    "name": "paragraph",
    "fromFormat": "markdown",
    "to": "plain",
    "input": "One\n\nTwo\n",
    "expected": "One\n\nTwo\n"
  },
  {
    "name": "paragraph",
    "fromFormat": "markdown",
    "to": "html5",
    "input": "One\n\nTwo\n",
    "expected": "<p>One</p>\n<p>Two</p>\n"
  }
] as const;

for (const mode of ["memory", "retained", "cli"] as const) it.each(cases)(`${mode} $fromFormat → $to: $name`, async test => {
  const fs = createMemoryFuseFileSystem(), bytes = new TextEncoder().encode(test.input);
  const options = {from: test.fromFormat, to: test.to, wrap: "none" as const};
  let output = "", error = "";
  const stdout = {async write(bytes: Uint8Array) {output += new TextDecoder().decode(bytes);}};
  try {
    if (mode === "memory") {
      const result = await convert([{bytes}], options, {});
      expect(result.kind).toBe("text");
      if (result.kind === "text") output = result.text;
    } else if (mode === "retained") {
      await convertToOutput([{bytes}], options, {workingFiles: {fs, directory: "/", cacheBytes: 16384},
        output: {...stdout, async close() {}, async abort() {}}});
    } else {
      expect(await createPandocCommand().execute({command: "pandoc", args: ["-f", test.fromFormat, "-t", test.to, "--wrap=none"],
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: (async function* () {yield bytes;})(), stdout,
        stderr: {async write(bytes) {error += new TextDecoder().decode(bytes);}}
      })).toEqual({exitCode: 0});
      expect(error).toBe("");
    }
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
    expect(output).toBe(test.expected);
  } finally {await fs.destroy();}
});


it("keeps large Unicode cells in caller storage across chunk boundaries", async () => {
  const word = "x".repeat(4095) + "🦊" + "中".repeat(4096), input = {bytes: new TextEncoder().encode(`a,b\n${word},é\n`)};
  const options = {from: "csv", to: "plain", wrap: "none" as const};
  const expected = await convert([input], options, {});
  const fs = createMemoryFuseFileSystem(); let output = "";
  const acquire = vi.spyOn(ExecutionContext.prototype, "acquire").mockRejectedValue(new Error("Document collection forbidden"));
  try {
    await convertToOutput([input], options, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
      async write(bytes) {expect(bytes.length).toBeLessThanOrEqual(16384); output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}
    }});
    expect(acquire).not.toHaveBeenCalled();
    expect(output).toBe(expected.kind === "text" ? expected.text : "unexpected binary");
    expect(output).toContain("-".repeat(12291));
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally {acquire.mockRestore(); await fs.destroy();}
});

it.each(["references", "retainedBytes", "outputBytes"] as const)("preserves table %s accounting and cleans up rejected output", async budget => {
  const input = {bytes: new TextEncoder().encode("a,b\n中,🦊\n")}, options = {from: "csv", to: "plain", wrap: "none" as const};
  for (const quota of [0, 5, 10, 20, 26, 27, 28, 40, 45, 50, 55, 60, 65, 70, 75, 80, 100, 200, 400, 800, 1600, 10000]) {
    const limits = {[budget]: quota};
    const expected = await convert([input], options, {limits}).catch(error => error);
    const fs = createMemoryFuseFileSystem(); let output = "";
    try {
      const actual = await convertToOutput([input], options, {limits, workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
        async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}
      }}).catch(error => error);
      if (expected instanceof Error) {
        expect(actual, `${budget}=${quota}`).toMatchObject({code: "E_LIMIT", ...(budget === "outputBytes" ? {} : {message: expected.message})});
        expect(output).toBe("");
      } else {expect(actual).not.toBeInstanceOf(Error); expect(output).toBe(expected.text);}
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } finally {await fs.destroy();}
  }
});
