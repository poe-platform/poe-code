import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { createSvgoCommand, type SvgoCommandsOptions } from "./index.js";

// Recorded SVGO 4.0.0 CLI output; elapsed milliseconds vary at runtime.
const source = '<svg>\n  <text x="1.23456">Hi é</text>\n</svg>';
const compact = '<svg><text x="1.235">Hi é</text></svg>';
async function run(args: string[], config?: string, options: SvgoCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.svg", new TextEncoder().encode(source));
    if (config) await writeFuseFile(fs, "/svgo.config.mjs", new TextEncoder().encode(config));
    let stdout = "",
      stderr = "";
    const result = await createSvgoCommand(options).execute({
      command: "svgo",
      args,
      cwd: "/",
      env: {},
      fs,
      signal: new AbortController().signal,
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
      }
    });
    return {
      ...result,
      stdout,
      stderr,
      file: new TextDecoder().decode(await readFuseFile(fs, "/input.svg"))
    };
  } finally {
    await fs.destroy();
  }
}

test.each(["--version", "-v"])("reports the bundled upstream version with %s", async (flag) => {
  expect(await run([flag, "missing.svg"])).toEqual({
    exitCode: 0,
    stdout: "4.0.0\n",
    stderr: "",
    file: source
  });
});

test.each([
  [
    "base64",
    "data:image/svg+xml;base64,PHN2Zz48dGV4dCB4PSIxLjIzNSI+SGkgw6k8L3RleHQ+PC9zdmc+",
    "data:image/svg+xml;base64,ZGF0YTppbWFnZS9zdmcreG1sO2Jhc2U2NCxQSE4yWno0OGRHVjRkQ0I0UFNJeExqSXpOU0krU0drZ3c2azhMM1JsZUhRK1BDOXpkbWMr"
  ],
  [
    "enc",
    "data:image/svg+xml,%3Csvg%3E%3Ctext%20x%3D%221.235%22%3EHi%20%C3%A9%3C%2Ftext%3E%3C%2Fsvg%3E",
    "data:image/svg+xml,data%3Aimage%2Fsvg%2Bxml%2C%253Csvg%253E%253Ctext%2520x%253D%25221.235%2522%253EHi%2520%25C3%25A9%253C%252Ftext%253E%253C%252Fsvg%253E"
  ],
  ["unenc", "data:image/svg+xml," + compact, "data:image/svg+xml,data:image/svg+xml," + compact]
])("encodes %s data URIs and decodes string input", async (format, uri, output) => {
  expect(await run(["--datauri=" + format])).toEqual({
    exitCode: 0,
    stdout: output,
    stderr: "",
    file: source
  });
  expect(await run(["-s", uri])).toEqual({
    exitCode: 0,
    stdout: compact,
    stderr: "",
    file: source
  });
});

test("decodes charset data URIs and leaves ordinary XML text intact", async () => {
  expect(await run(["-s", "data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E"])).toMatchObject({
    exitCode: 0,
    stdout: "<svg/>",
    stderr: ""
  });
  expect(await run([])).toEqual({ exitCode: 0, stdout: compact, stderr: "", file: source });
});

test.each(["lf", "crlf"])("applies %s line endings and final newline", async (eol) => {
  const newline = eol === "lf" ? "\n" : "\r\n";
  expect(await run(["--eol", eol, "--final-newline"])).toMatchObject({
    exitCode: 0,
    stdout: compact + newline,
    stderr: ""
  });
  expect(await run(["--pretty", "--indent", "20", "--eol", eol])).toMatchObject({
    exitCode: 0,
    stdout: `<svg>${newline}${" ".repeat(20)}<text x="1.235">Hi é</text>${newline}</svg>${newline}`,
    stderr: ""
  });
});

test.each([16, 20, 21, -1])("accepts and clamps precision %s like upstream", async (precision) => {
  expect(await run(["-p", String(precision)])).toMatchObject({
    exitCode: 0,
    stdout: `<svg><text x="${precision < 0 ? "1" : "1.23456"}">Hi é</text></svg>`,
    stderr: ""
  });
});

test("prints file timing and byte savings, and quiet suppresses only status", async () => {
  const result = await run(["input.svg", "--no-color"]);
  expect(result).toMatchObject({ exitCode: 0, stderr: "", file: compact });
  expect(result.stdout).toMatch(
    /^\ninput.svg:\nDone in \d+ ms!\n0\.044 KiB - 13\.3% = 0\.038 KiB\n$/
  );
  for (const flag of ["-q", "--quiet"])
    expect(await run(["input.svg", flag])).toEqual({
      exitCode: 0,
      stdout: "",
      stderr: "",
      file: compact
    });
  expect(await run(["--quiet", "--no-color"])).toMatchObject({
    exitCode: 0,
    stdout: compact,
    stderr: ""
  });
});

test("config formatting and quiet settings work with CLI overrides", async () => {
  const config =
    'export default {quiet: true, datauri: "unenc", js2svg: {eol: "crlf", finalNewline: true}};';
  expect(await run(["input.svg"], config)).toEqual({
    exitCode: 0,
    stdout: "",
    stderr: "",
    file: "data:image/svg+xml,data:image/svg+xml," + compact + "\r\n"
  });
  expect(await run(["--eol=lf", "--datauri=unenc"], config)).toMatchObject({
    exitCode: 0,
    stdout: "data:image/svg+xml,data:image/svg+xml," + compact + "\n",
    stderr: ""
  });
});

test.each([
  ["--datauri", "bad"],
  ["--eol", "bad"],
  ["--precision", "bad"],
  ["--indent", "bad"],
  ["--datauri"]
])("rejects invalid formatting without writes: %j", async (...args) => {
  const result = await run(["input.svg", ...args]);
  expect(result).toMatchObject({ exitCode: 1, stdout: "", file: source });
  expect(result.stderr).toContain("svgo:");
});

test("encoded output and indentation remain bounded before file writes", async () => {
  for (const args of [
    ["--datauri", "base64"],
    ["--pretty", "--indent", "1000000000"]
  ]) {
    const result = await run(["input.svg", ...args], undefined, { limits: { maxOutputBytes: 50 } });
    expect(result).toMatchObject({ exitCode: 1, stdout: "", file: source });
    expect(result.stderr).toContain("svgo:");
  }
});

test("negative indentation uses tabs and transport preserves Unicode at small input limits", async () => {
  expect(await run(["--pretty", "--indent", "-1"])).toMatchObject({
    exitCode: 0,
    stdout: '<svg>\n\t<text x="1.235">Hi é</text>\n</svg>\n',
    stderr: ""
  });
  expect(
    await run(["-s", "<svg><text>😀</text></svg>"], undefined, { limits: { maxInputBytes: 28 } })
  ).toMatchObject({ exitCode: 0, stdout: "<svg><text>😀</text></svg>", stderr: "" });
});
