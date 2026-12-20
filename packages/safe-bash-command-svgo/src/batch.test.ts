import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import {
  createCommandArguments,
  dirname,
  mkdirFusePath,
  readFuseFile,
  statFusePath,
  symlinkFusePath,
  writeFuseFile
} from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { expect, test, vi } from "vitest";
import { createSvgoCommand, type SvgoCommandsOptions } from "./index.js";

// SVGO 4.0.0 coa.js: variadic input/output, unmatched outputs stay in place,
// folders select .svg case-insensitively and exclude regexes match basenames.
const source = "<svg><!-- remove --><text>Hello</text></svg>";
const optimized = "<svg><text>Hello</text></svg>";
async function run(
  args: string[],
  files: Record<string, string> = {},
  options: SvgoCommandsOptions = {},
  fs = createMemoryFuseFileSystem(),
  signal = new AbortController().signal
) {
  for (const [path, data] of Object.entries(files)) {
    await mkdirFusePath(fs, dirname(path), { recursive: true });
    await writeFuseFile(fs, path, new TextEncoder().encode(data));
  }
  let stdout = "",
    stderr = "",
    stdinPulls = 0;
  const result = await createSvgoCommand(options).execute({
    command: "svgo",
    args: createCommandArguments(["--quiet", ...args]).args,
    cwd: "/",
    env: {},
    fs,
    signal,
    stdin: (async function* () {
      stdinPulls++;
      yield new TextEncoder().encode(source);
    })(),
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
  return { ...result, stdout, stderr, fs, stdinPulls };
}
async function contents(fs: ReturnType<typeof createMemoryFuseFileSystem>, path: string) {
  return new TextDecoder().decode(await readFuseFile(fs, path));
}

// Recorded SVGO 4.0.0 result: -q --pretty=false a.svg exits 1 with empty
// stdout, identifies --pretty=false in stderr, and leaves the input unchanged.
test.each([
  "--pretty=false",
  "--pretty=",
  "--multipass=false",
  "--final-newline=false",
  "--no-color=false",
  "--quiet=false",
  "--recursive=false",
  "--show-plugins=false",
  "--version=false",
  "--help=false"
])("rejects attached boolean values before writing: %s", async (arg) => {
  const file = "<svg><!-- remove --><text>file</text></svg>";
  const result = await run(["-q", arg, "a.svg"], { "/a.svg": file });
  expect(result).toMatchObject({ exitCode: 1, stdout: "" });
  expect(result.stderr).toContain(arg);
  expect(await readFuseFile(result.fs, "/a.svg")).toEqual(new TextEncoder().encode(file));
});

test("accepts pretty and an attached input value", async () => {
  const result = await run(["--pretty", "--indent=2", "--input=a.svg"], { "/a.svg": source });
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(await contents(result.fs, "/a.svg")).toBe("<svg>\n  <text>Hello</text>\n</svg>\n");
});

// Recorded SVGO 4.0.0 results for attached precision, input, and string values.
test.each([
  { option: "-p", value: "2", operands: ["a.svg"], stdout: "", file: "<svg><text>file</text></svg>" },
  { option: "-i", value: "a.svg", operands: [], stdout: "", file: "<svg><text>file</text></svg>" },
  {
    option: "-s", value: "<svg><!-- remove --><text>literal</text></svg>", operands: [],
    stdout: "<svg><text>literal</text></svg>", file: "<svg><!-- remove --><text>file</text></svg>"
  }
])("accepts attached and spaced $option values", async ({ option, value, operands, stdout, file }) => {
  for (const args of [[option + value, ...operands], [option, value, ...operands]]) {
    const result = await run(["-q", ...args], {
      "/a.svg": "<svg><!-- remove --><text>file</text></svg>"
    });
    expect(result).toMatchObject({ exitCode: 0, stdout, stderr: "" });
    expect(await contents(result.fs, "/a.svg")).toBe(file);
  }
});

test("accepts attached folder and variadic output values", async () => {
  const result = await run(["-fassets", "-oout/"], { "/assets/a.svg": source });
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(await contents(result.fs, "/out/a.svg")).toBe(optimized);
  expect(await contents(result.fs, "/assets/a.svg")).toBe(source);
});

test.each(["-i", "-f", "-s", "-o", "-p"])("rejects a missing value for %s", async (arg) => {
  const result = await run([arg], { "/a.svg": source });
  expect(result).toMatchObject({ exitCode: 1, stdout: "", stderr: `svgo: missing value for ${arg}\n` });
  expect(await contents(result.fs, "/a.svg")).toBe(source);
});

test.each([
  ["--input=a.svg", "b.svg", "--output=out/"],
  ["-ia.svg", "b.svg", "-oout/a.svg", "out/b.svg"],
  ["a.svg", "b.svg", "-o", "out/a.svg", "out/b.svg"],
  ["-i", "a.svg", "b.svg", "-o", "out/"],
  ["-i", "a.svg", "-i", "b.svg", "-o", "out/a.svg", "-o", "out/b.svg"]
])("maps multiple inputs and outputs: %j", async (...args) => {
  const result = await run(args, { "/a.svg": source, "/b.svg": source });
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  for (const name of ["a", "b"]) {
    expect(await contents(result.fs, `/out/${name}.svg`)).toBe(optimized);
    expect(await contents(result.fs, `/${name}.svg`)).toBe(source);
  }
});

test("unpaired inputs are optimized in place and multiple stdout targets concatenate", async () => {
  const result = await run(["a.svg", "b.svg", "-o", "out.svg"], {
    "/a.svg": source,
    "/b.svg": source
  });
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(await contents(result.fs, "/a.svg")).toBe(source);
  expect(await contents(result.fs, "/out.svg")).toBe(optimized);
  expect(await contents(result.fs, "/b.svg")).toBe(optimized);
  expect(
    await run(["a.svg", "b.svg", "-o", "-", "-"], { "/a.svg": source, "/b.svg": source })
  ).toMatchObject({ exitCode: 0, stdout: optimized + optimized, stderr: "" });
});

test.each(["-f", "--folder", "operand"])(
  "recursively maps folders with basename regex exclusions: %s",
  async (flag) => {
    const args = flag === "operand" ? ["assets"] : [flag, "assets"];
    const result = await run([...args, "-r", "--exclude", "^skip", "draft\\.svg$", "-o", "out"], {
      "/assets/top.SVG": source,
      "/assets/sub/nested.svg": source,
      "/assets/skip.svg": source,
      "/assets/sub/draft.svg": source,
      "/assets/sub/readme.txt": "keep",
      "/assets/skip-directory/keep.svg": source
    });
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    for (const name of ["top.SVG", "sub/nested.svg", "skip-directory/keep.svg"])
      expect(await contents(result.fs, `/out/${name}`)).toBe(optimized);
    for (const name of ["skip.svg", "sub/draft.svg", "sub/readme.txt"])
      await expect(statFusePath(result.fs, `/out/${name}`)).rejects.toMatchObject({
        code: "ENOENT"
      });
    expect(await contents(result.fs, "/assets/top.SVG")).toBe(source);
  }
);

// Recorded SVGO CLI 4.0.0 selections: digits are ASCII; whitespace includes
// FEFF, excludes NEL (0085), and includes ordinary and nonbreaking spaces.
// Word selections are also recorded from SVGO CLI 4.0.0: only ASCII letters,
// digits, and underscore are word characters, including at word boundaries.
const exclusionFiles = [
  "draft.svg", "DRAFT.SVG", "café.svg", "１２.svg", "11.svg", "a b.svg",
  "🐱.svg", "keep.svg", "two-two.svg", "a\ufeffb.svg", "a\u0085b.svg", "a\u00a0b.svg"
];
test.each([
  { pattern: "^a\\sb", untouched: ["a b.svg", "a\ufeffb.svg", "a\u00a0b.svg"] },
  { pattern: "^a\\Sb", untouched: ["a\u0085b.svg"] },
  { pattern: "^a\\s", untouched: ["a b.svg", "a\ufeffb.svg", "a\u00a0b.svg"] },
  { pattern: "draft", untouched: ["draft.svg"] },
  // Recorded SVGO CLI 4.0.0: a supplementary character consumes two dots.
  { pattern: "^..\\.svg$", untouched: ["１２.svg", "11.svg", "🐱.svg"] },
  { pattern: "^🐱\\.svg$", untouched: ["🐱.svg"] },
  { pattern: "^\\d+", untouched: ["11.svg"] },
  { pattern: "^\\D+\\.svg$", untouched: [
    "draft.svg", "café.svg", "１２.svg", "a b.svg", "🐱.svg", "keep.svg",
    "two-two.svg", "a\ufeffb.svg", "a\u0085b.svg", "a\u00a0b.svg"
  ] },
  { pattern: "^[\\d]+", untouched: ["11.svg"] },
  { pattern: "^[^\\D]+", untouched: ["11.svg"] },
  { pattern: "^[\\D]+\\.svg$", untouched: [
    "draft.svg", "café.svg", "１２.svg", "a b.svg", "🐱.svg", "keep.svg",
    "two-two.svg", "a\ufeffb.svg", "a\u0085b.svg", "a\u00a0b.svg"
  ] },
  { pattern: "^caf\\b", untouched: ["café.svg"] },
  { pattern: "^\\W+\\.svg$", untouched: ["１２.svg", "🐱.svg"] },
  { pattern: "^\\w+\\.svg$", untouched: ["draft.svg", "11.svg", "keep.svg"] },
  { pattern: "^caf\\B", untouched: [] },
  { pattern: "^\\B１２", untouched: ["１２.svg"] },
  { pattern: "^\\b１２", untouched: [] },
  { pattern: "^[\\w]+\\.svg$", untouched: ["draft.svg", "11.svg", "keep.svg"] },
  { pattern: "^[\\W]+\\.svg$", untouched: ["１２.svg", "🐱.svg"] },
  { pattern: "^[^\\w]+\\.svg$", untouched: ["１２.svg", "🐱.svg"] },
  { pattern: "^[^\\W]+\\.svg$", untouched: ["draft.svg", "11.svg", "keep.svg"] },
  { pattern: "^[\\Wcafé]+\\.svg$", untouched: ["café.svg", "１２.svg", "🐱.svg"] },
  { pattern: "^a[\\s]b", untouched: ["a b.svg", "a\ufeffb.svg", "a\u00a0b.svg"] },
  { pattern: "^a[\\S]b", untouched: ["a\u0085b.svg"] },
  { pattern: "^a[^\\s]b", untouched: ["a\u0085b.svg"] },
  { pattern: "^a[^\\S]b", untouched: ["a b.svg", "a\ufeffb.svg", "a\u00a0b.svg"] },
  { pattern: "^a[\\S ]b", untouched: ["a b.svg", "a\u0085b.svg"] }
])("excludes the JavaScript filenames for $pattern", async ({ pattern, untouched }) => {
  const original = "<svg><!-- remove --><text>é</text></svg>";
  const result = await run(["-f", "assets", "--exclude", pattern],
    Object.fromEntries(exclusionFiles.map(name => [`/assets/${name}`, original])));
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  const changed: string[] = [], unchanged: string[] = [];
  for (const name of exclusionFiles) {
    const data = await contents(result.fs, `/assets/${name}`);
    if (data === original) unchanged.push(name);
    else {
      expect(data).toBe("<svg><text>é</text></svg>");
      changed.push(name);
    }
  }
  expect(unchanged).toEqual(untouched);
  expect(changed).toEqual(exclusionFiles.filter(name => !untouched.includes(name)));
});

test("exclusion whitespace translation preserves escaped backslashes and brackets", async () => {
  const result = await run(["-f", "assets", "--exclude", "^a\\\\sb", "^a\\[\\s\\]b"], {
    "/assets/a\\sb.svg": source,
    "/assets/a[\ufeff]b.svg": source,
    "/assets/a\ufeffb.svg": source
  });
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(await contents(result.fs, "/assets/a\\sb.svg")).toBe(source);
  expect(await contents(result.fs, "/assets/a[\ufeff]b.svg")).toBe(source);
  expect(await contents(result.fs, "/assets/a\ufeffb.svg")).toBe(optimized);
});

test("word exclusion translation preserves escaped tokens and class backspace", async () => {
  const result = await run(["-f", "assets", "--exclude", "^a\\\\w", "^a\\\\b", "^a[\\b]", "^a[\\B]", "^a\\[\\w\\]"], {
    "/assets/a\\w.svg": source,
    "/assets/a\\b.svg": source,
    "/assets/a\b.svg": source,
    "/assets/aB.svg": source,
    "/assets/a[Z].svg": source,
    "/assets/a[é].svg": source,
    "/assets/ab.svg": source
  });
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  for (const name of ["a\\w", "a\\b", "a\b", "aB", "a[Z]"])
    expect(await contents(result.fs, `/assets/${name}.svg`)).toBe(source);
  for (const name of ["a[é]", "ab"])
    expect(await contents(result.fs, `/assets/${name}.svg`)).toBe(optimized);
});

test("digit exclusion translation preserves escaped backslashes and brackets", async () => {
  const result = await run(["-f", "assets", "--exclude", "^a\\\\d", "^a\\[\\d\\]"], {
    "/assets/a\\d.svg": source,
    "/assets/a[1].svg": source,
    "/assets/a[１].svg": source
  });
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(await contents(result.fs, "/assets/a\\d.svg")).toBe(source);
  expect(await contents(result.fs, "/assets/a[1].svg")).toBe(source);
  expect(await contents(result.fs, "/assets/a[１].svg")).toBe(optimized);
});

test("folder mode is shallow by default and defaults to in-place writes", async () => {
  const result = await run(["--folder", "assets"], {
    "/assets/top.svg": source,
    "/assets/sub/nested.svg": source
  });
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(await contents(result.fs, "/assets/top.svg")).toBe(optimized);
  expect(await contents(result.fs, "/assets/sub/nested.svg")).toBe(source);
});

test.each([
  { pattern: ".*", diagnostic: "No SVG files have been found in 'assets' directory." },
  { pattern: "[", diagnostic: "unterminated bracket expression" }
])("folder exclusion $pattern fails without changing files", async ({ pattern, diagnostic }) => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/assets");
  await writeFuseFile(fs, "/assets/a.svg", new TextEncoder().encode(source));
  const write = vi.spyOn(fs, "write");
  const result = await run(
    ["-f", "assets", "--exclude", pattern],
    {},
    { limits: { maxEntries: 10 } },
    fs
  );
  expect(result).toMatchObject({ exitCode: 1, stdout: "", stderr: `svgo: ${diagnostic}\n` });
  expect(await contents(fs, "/assets/a.svg")).toBe(source);
  expect(write).not.toHaveBeenCalled();
});

test("folder exclusion keeps a selectable file with sufficient entry allowance", async () => {
  const result = await run(
    ["-f", "assets", "--exclude", "^skip"],
    { "/assets/a.svg": source, "/assets/skip.svg": source },
    { limits: { maxEntries: 10 } }
  );
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(await contents(result.fs, "/assets/a.svg")).toBe(optimized);
  expect(await contents(result.fs, "/assets/skip.svg")).toBe(source);
});

test("input and output byte limits apply across a batch", async () => {
  for (const limits of [{ maxInputBytes: source.length }, { maxOutputBytes: optimized.length }]) {
    const result = await run(
      ["a.svg", "b.svg"],
      { "/a.svg": source, "/b.svg": source },
      { limits }
    );
    expect(result).toMatchObject({ exitCode: 1, stdout: "" });
    expect(result.stderr).toContain(
      "maxInputBytes" in limits ? "EFBIG" : "output byte limit exceeded"
    );
    expect(await contents(result.fs, "/a.svg")).toBe(optimized);
    expect(await contents(result.fs, "/b.svg")).toBe(source);
  }
});

// Recorded SVGO 4.0.0: a later dash reads the file, but its default output is stdout.
test.each([["a.svg", "-"], ["-i", "a.svg", "-"]])(
  "reads a later dash as a file without pulling stdin: %j",
  async (...args) => {
    const file = "<svg><!-- comment --><text>a.svg</text></svg>";
    const dash = "<svg><!-- comment --><text>-</text></svg>";
    const result = await run(args, { "/a.svg": file, "/-": dash });
    expect(result).toMatchObject({
      exitCode: 0, stdout: "<svg><text>-</text></svg>", stderr: "", stdinPulls: 0
    });
    expect(await contents(result.fs, "/a.svg")).toBe("<svg><text>a.svg</text></svg>");
    expect(await contents(result.fs, "/-")).toBe(dash);
  }
);

test("later dash files share the cumulative input byte limit", async () => {
  const result = await run(
    ["a.svg", "-"],
    { "/a.svg": source, "/-": source },
    { limits: { maxInputBytes: source.length } }
  );
  expect(result).toMatchObject({ exitCode: 1, stdout: "", stdinPulls: 0 });
  expect(result.stderr).toContain("EFBIG");
  expect(await contents(result.fs, "/a.svg")).toBe(optimized);
  expect(await contents(result.fs, "/-")).toBe(source);
});

test("a single dash reads stdin while ./- optimizes the file in place", async () => {
  const dash = "<svg><!-- comment --><text>-</text></svg>";
  const stdin = await run(["-"], { "/-": dash });
  expect(stdin).toMatchObject({ exitCode: 0, stdout: optimized, stderr: "", stdinPulls: 1 });
  expect(await contents(stdin.fs, "/-")).toBe(dash);
  const file = await run(["./-"], { "/-": dash });
  expect(file).toMatchObject({ exitCode: 0, stdout: "", stderr: "", stdinPulls: 0 });
  expect(await contents(file.fs, "/-")).toBe("<svg><text>-</text></svg>");
});

// SVGO 4.0.0 selects stdin exclusively when the first input is a dash.
test.each([
  ["-", "a.svg"],
  ["-i", "-", "a.svg"],
  ["-", "a.svg", "-o", "-", "extra.svg"]
])("leading stdin ignores later files and outputs: %j", async (...args) => {
  const fs = createMemoryFuseFileSystem();
  const file = "<svg><!-- remove --><text>file</text></svg>";
  await writeFuseFile(fs, "/a.svg", new TextEncoder().encode(file));
  const write = vi.spyOn(fs, "write");
  const result = await run(args, {}, {}, fs);
  expect(result).toMatchObject({ exitCode: 0, stdout: optimized, stderr: "" });
  expect(await contents(fs, "/a.svg")).toBe(file);
  expect(write).not.toHaveBeenCalled();
  await expect(statFusePath(fs, "/extra.svg")).rejects.toMatchObject({ code: "ENOENT" });
});

test("leading stdin uses only its first file output", async () => {
  const result = await run(["-", "missing.svg", "-o", "out.svg", "extra.svg"]);
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(await contents(result.fs, "/out.svg")).toBe(optimized);
  await expect(statFusePath(result.fs, "/extra.svg")).rejects.toMatchObject({ code: "ENOENT" });
});

// Recorded SVGO 4.0.0 behavior: explicit inputs take precedence over --string.
test.each([["a.svg"], ["-i", "a.svg"]])(
  "file input takes precedence over a string: %j",
  async (...args) => {
    const file = "<svg><!-- remove --><text>file</text></svg>";
    const result = await run([...args, "-s", "<svg><text>literal</text></svg>"], {
      "/a.svg": file
    });
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    expect(await contents(result.fs, "/a.svg")).toBe("<svg><text>file</text></svg>");
  }
);

test.each([["-"], ["--input", "-"]])(
  "explicit stdin takes precedence over a string: %j",
  async (...args) => {
    const result = await run([...args, "--string", "<svg><text>literal</text></svg>"], {
      "/a.svg": source
    });
    expect(result).toMatchObject({ exitCode: 0, stdout: optimized, stderr: "" });
    expect(await contents(result.fs, "/a.svg")).toBe(source);
  }
);

test("standalone string takes precedence over implicit stdin", async () => {
  const result = await run(["-s", "<svg><!-- remove --><text>literal</text></svg>"]);
  expect(result).toMatchObject({
    exitCode: 0,
    stdout: "<svg><text>literal</text></svg>",
    stderr: ""
  });
});

test("single stdin and string inputs still write to stdout", async () => {
  for (const args of [[], ["-"], ["-s", source]])
    expect(await run(args)).toMatchObject({ exitCode: 0, stdout: optimized, stderr: "" });
});

// Recorded SVGO 4.0.0 result: repeated --string selects only the final literal.
test.each([
  ["-s", "-s"],
  ["--string", "--string"],
  ["-s", "--string"],
  ["--string", "-s"],
  ["-s", "--string="]
])("selects the final literal without file writes: %s %s", async (first, last) => {
  const fs = createMemoryFuseFileSystem();
  const file = "<svg><!-- remove --><text>file</text></svg>";
  const literal = "<svg><!-- remove --><text>literal</text></svg>";
  await writeFuseFile(fs, "/a.svg", new TextEncoder().encode(file));
  const write = vi.spyOn(fs, "write");
  const result = await run(
    [first, source, ...(last.endsWith("=") ? [last + literal] : [last, literal])],
    {},
    {},
    fs
  );
  expect(result).toMatchObject({
    exitCode: 0,
    stdout: "<svg><text>literal</text></svg>",
    stderr: ""
  });
  expect(await contents(fs, "/a.svg")).toBe(file);
  expect(write).not.toHaveBeenCalled();
});

test("maps existing output directories and keeps explicit input precedence", async () => {
  const result = await run(["ignored.svg", "--input=a.svg", "--input=b.svg", "--output=out"], {
    "/a.svg": source,
    "/b.svg": source,
    "/out/keep.txt": "keep"
  });
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(await contents(result.fs, "/out/a.svg")).toBe(optimized);
  expect(await contents(result.fs, "/out/b.svg")).toBe(optimized);
  expect(await contents(result.fs, "/out/keep.txt")).toBe("keep");
});

test("ends option parsing for multiple dash-prefixed operands", async () => {
  const result = await run(["--", "-ia.svg", "-p2"], { "/-ia.svg": source, "/-p2": source });
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(await contents(result.fs, "/-ia.svg")).toBe(optimized);
  expect(await contents(result.fs, "/-p2")).toBe(optimized);
});

test("bounds directory entries before creating any output", async () => {
  const result = await run(
    ["-f", "assets", "-r", "-o", "out"],
    {
      "/assets/a.svg": source,
      "/assets/sub/b.svg": source
    },
    { limits: { maxEntries: 1 } }
  );
  expect(result).toMatchObject({ exitCode: 1, stdout: "" });
  expect(result.stderr).toBe("svgo: EFBIG: file too large, readdir\n");
  await expect(statFusePath(result.fs, "/out")).rejects.toMatchObject({ code: "ENOENT" });
  expect(await contents(result.fs, "/assets/a.svg")).toBe(source);
  expect(await contents(result.fs, "/assets/sub/b.svg")).toBe(source);
  expect(() => createSvgoCommand({ limits: { maxEntries: -1 } })).toThrow();
});

test("writes folder outputs with sufficient directory entry allowance", async () => {
  const result = await run(
    ["-f", "assets", "-r", "-o", "out"],
    {
      "/assets/a.svg": source,
      "/assets/sub/b.svg": source
    },
    { limits: { maxEntries: 3 } }
  );
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(await contents(result.fs, "/out/a.svg")).toBe(optimized);
  expect(await contents(result.fs, "/out/sub/b.svg")).toBe(optimized);
  expect(await contents(result.fs, "/assets/a.svg")).toBe(source);
  expect(await contents(result.fs, "/assets/sub/b.svg")).toBe(source);
});

test("does not recurse through directory symlinks", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/assets");
  await symlinkFusePath(fs, "/assets", "/assets/loop");
  const result = await run(["-f", "assets", "-r"], { "/assets/a.svg": source }, {}, fs);
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(await contents(fs, "/assets/a.svg")).toBe(optimized);
});

test("folder discovery observes cancellation before writes", async () => {
  const controller = new AbortController(),
    fs = createMemoryFuseFileSystem();
  const reason = new Error("stop traversal");
  registerYieldCheckpoint(controller.signal, () => controller.abort(reason));
  await expect(
    run(["-f", "assets", "-r", "-o", "out"], { "/assets/a.svg": source }, {}, fs, controller.signal)
  ).rejects.toBe(reason);
  await expect(statFusePath(fs, "/out")).rejects.toMatchObject({ code: "ENOENT" });
});

test.each(["(a+)+$", "(\\s+)+$", "[\\S]{101}", "[\\D]{101}", "[\\d]{101}", "(\\w+)+$", "[\\W]{101}", "\\b".repeat(101), "\\B".repeat(101)])("exclusion regex work is bounded: %s", async pattern => {
  const result = await run(
    ["-f", "assets", "--exclude", pattern],
    {
      ["/assets/" + (pattern.includes("\\s") ? " " : "a").repeat(80) + "x.svg"]: source
    },
    { limits: { maxLayoutCost: 100 } }
  );
  expect(result).toMatchObject({ exitCode: 1, stdout: "" });
  expect(result.stderr).toContain("limit");
});

// Recorded SVGO 4.0.0: config recursion is enabled by true or CLI -r;
// false and an omitted setting stay shallow unless -r is supplied.
test.each([
  { config: "{recursive:true}", cli: false, nested: true },
  { config: "{recursive:true}", cli: true, nested: true },
  { config: "{recursive:false}", cli: false, nested: false },
  { config: "{recursive:false}", cli: true, nested: true },
  { config: "{}", cli: false, nested: false },
  { config: "{}", cli: true, nested: true }
].flatMap(row => [false, true].map(explicit => ({ ...row, explicit }))))(
  "folder config $config, CLI recursion $cli, explicit config $explicit",
  async ({ config, cli, nested, explicit }) => {
    const original = "<svg><!-- remove --><text>é</text></svg>";
    const expected = "<svg><text>é</text></svg>";
    const configPath = explicit ? "/custom.mjs" : "/svgo.config.mjs";
    const result = await run([
      "-f", "assets", ...(cli ? ["-r"] : []),
      ...(explicit ? ["--config", configPath] : [])
    ], {
      [configPath]: `export default ${config}`,
      ...(explicit ? { "/svgo.config.mjs": "throw new Error('ignored config')" } : {}),
      "/assets/a.svg": original,
      "/assets/sub/b.svg": original,
      "/assets/sub/deep/c.svg": original,
      "/assets/sub/keep.txt": original,
      "/sibling.svg": original
    });
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    expect(await contents(result.fs, "/assets/a.svg")).toBe(expected);
    for (const path of ["/assets/sub/b.svg", "/assets/sub/deep/c.svg"])
      expect(await contents(result.fs, path)).toBe(nested ? expected : original);
    for (const path of ["/assets/sub/keep.txt", "/sibling.svg"])
      expect(await contents(result.fs, path)).toBe(original);
    expect(await contents(result.fs, configPath)).toBe(`export default ${config}`);
  }
);

test.each([
  { limits: { maxEntries: 4 }, error: "EFBIG", firstWritten: false },
  { limits: { maxLayoutCost: 20 }, error: "limit", firstWritten: false },
  { limits: { maxInputBytes: source.length }, error: "EFBIG", firstWritten: true },
  { limits: { maxOutputBytes: optimized.length }, error: "output byte limit", firstWritten: true }
])("config recursion preserves batch limits: $limits", async ({ limits, error, firstWritten }) => {
  const result = await run(["-f", "assets", "--exclude", "^skip"], {
    "/svgo.config.mjs": "export default {recursive:true}",
    "/assets/a.svg": source,
    "/assets/sub/b.svg": source,
    "/assets/sub/deep/c.svg": source
  }, { limits });
  expect(result).toMatchObject({ exitCode: 1, stdout: "" });
  expect(result.stderr).toContain(error);
  expect(await contents(result.fs, "/assets/a.svg")).toBe(firstWritten ? optimized : source);
  expect(await contents(result.fs, "/assets/sub/b.svg")).toBe(source);
  expect(await contents(result.fs, "/assets/sub/deep/c.svg")).toBe(source);
});

test("recursive folders share one config evaluation and plugin state", async () => {
  const result = await run(["-f", "assets"], {
    "/svgo.config.mjs": `
      import fs from "node:fs";
      fs.writeFileSync("/evaluations", fs.readFileSync("/evaluations", "utf8") + "1");
      let serial = 0;
      export default {recursive:true, plugins:[{name:"serial", fn(root) {
        root.children[0].attributes["data-index"] = String(++serial);
      }}]};`,
    "/evaluations": "",
    "/assets/a.svg": "<svg/>",
    "/assets/sub/b.svg": "<svg/>",
    "/assets/sub/deep/c.svg": "<svg/>",
    "/assets/sub/svgo.config.mjs": "throw new Error('must not load per directory')"
  });
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(await contents(result.fs, "/evaluations")).toBe("1");
  for (const [i, path] of ["/assets/a.svg", "/assets/sub/b.svg", "/assets/sub/deep/c.svg"].entries())
    expect(await contents(result.fs, path)).toBe(`<svg data-index="${i + 1}"/>`);
});

test("config recursion succeeds within shared discovery and byte budgets", async () => {
  const result = await run(["-f", "assets", "--exclude", "^skip"], {
    "/svgo.config.mjs": "export default {recursive:true}",
    "/assets/a.svg": source,
    "/assets/sub/b.svg": source,
    "/assets/sub/deep/c.svg": source
  }, { limits: {
    maxEntries: 5, maxLayoutCost: 100,
    maxInputBytes: source.length * 3, maxOutputBytes: optimized.length * 3
  } });
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  for (const path of ["/assets/a.svg", "/assets/sub/b.svg", "/assets/sub/deep/c.svg"])
    expect(await contents(result.fs, path)).toBe(optimized);
});
