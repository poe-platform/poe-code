import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import {
  createCommandArguments,
  mkdirFusePath,
  readFuseFile,
  toByteSource,
  writeFuseFile
} from "safe-bash-contracts";
import { expect, test, vi } from "vitest";
import { createSvgoCommand } from "./index.js";

const source = "<svg><!-- remove --><text>é</text></svg>";
// Exercise command selection and file writes without starting QuickJS per file.
// The optimizer itself is covered by optimization.test.ts.
vi.mock("./optimize.js", () => ({
  async optimize(
    _context: unknown,
    _limits: unknown,
    inputs: (recursive: boolean) => AsyncIterable<{ source: string }>,
    _options: unknown,
    _reserve: unknown,
    _retain: unknown,
    publish: (result: { data: string; info: string }) => Promise<void>
  ) {
    for await (const input of inputs(false)) {
      expect(input.source).toBe(source);
      await publish({ data: "<svg><text>é</text></svg>", info: "" });
    }
  }
}));
const files = [
  "draft.svg",
  "DRAFT.SVG",
  "café.svg",
  "１２.svg",
  "11.svg",
  "a b.svg",
  "🐱.svg",
  "keep.svg",
  "two-two.svg",
  "a\ufeffb.svg",
  "a\u0085b.svg",
  "a\u00a0b.svg"
];

async function run(pattern: string, names = files, maxLayoutCost?: number) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/assets");
  for (const name of names)
    await writeFuseFile(fs, `/assets/${name}`, new TextEncoder().encode(source));
  let stderr = "";
  const result = await createSvgoCommand(
    maxLayoutCost === undefined ? {} : { limits: { maxLayoutCost } }
  ).execute({
    command: "svgo",
    args: createCommandArguments(["-f", "assets", "--exclude", pattern]).args,
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: toByteSource(""),
    stdout: { async write() {} },
    stderr: {
      async write(bytes) {
        stderr += new TextDecoder().decode(bytes);
      }
    }
  });
  const changed: string[] = [],
    untouched: string[] = [];
  for (const name of names) {
    const data = new TextDecoder().decode(await readFuseFile(fs, `/assets/${name}`));
    if (data === source) untouched.push(name);
    else {
      expect(data).toBe("<svg><text>é</text></svg>");
      changed.push(name);
    }
  }
  return { ...result, stderr, changed, untouched };
}

// Recorded SVGO CLI 4.0.0 selections, with the same filenames and argument arrays.
test.each(["^draft", "^\\x64raft", "^\\u0064raft"])(
  "excludes escaped initial letters: %s",
  async (pattern) => {
    expect(await run(pattern)).toEqual({
      exitCode: 0,
      stderr: "",
      untouched: ["draft.svg"],
      changed: files.slice(1)
    });
  }
);

test.each([
  ["^[\\x64-\\u0066]raft", ["draft.svg", "eraft.svg"], ["graft.svg"]],
  ["^a\\x2eb", ["a.b.svg"], ["axb.svg"]],
  ["^a[\\u005d]b", ["a]b.svg"], ["ab.svg"]],
  ["^a[\\x2d]b", ["a-b.svg"], ["ab.svg"]],
  ["^a\\u005cb", ["a\\b.svg"], ["ab.svg"]],
  ["^a\\\\x64", ["a\\x64.svg"], ["ad.svg"]],
  ["^a\\x6z", ["ax6z.svg"], ["a6z.svg"]],
  ["^a\\u064z", ["au064z.svg"], ["a064z.svg"]]
] as const)("preserves escape and class syntax: %s", async (pattern, untouched, changed) => {
  expect(await run(pattern, [...untouched, ...changed])).toEqual({
    exitCode: 0,
    stderr: "",
    untouched,
    changed
  });
});

test.each(["\\x64".repeat(101), "\\u0064".repeat(101), "(\\x64+)+$"])(
  "bounds escaped exclusion work before writes: %s",
  async (pattern) => {
    const names = ["d".repeat(80) + "x.svg"];
    const result = await run(pattern, names, 100);
    expect(result).toMatchObject({ exitCode: 1, changed: [], untouched: names });
    expect(result.stderr).toContain("limit");
  }
);
