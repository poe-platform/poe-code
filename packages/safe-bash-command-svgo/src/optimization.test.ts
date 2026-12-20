import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createSvgoCommand, type SvgoCommandsOptions } from "./index.js";

async function run(
  source: string,
  args: string[] = [],
  options: SvgoCommandsOptions = {},
  signal = new AbortController().signal
) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.svg", new TextEncoder().encode(source));
  let stdout = "",
    stderr = "";
  const result = await createSvgoCommand(options).execute({
    command: "svgo",
    args: createCommandArguments(args).args,
    cwd: "/",
    env: {},
    fs,
    signal,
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
}

test("the pinned optimizer applies default optimizations to stdin and files", async () => {
  const source =
    '<svg xmlns="http://www.w3.org/2000/svg"><rect id="unused-long-id" x="0" y="0" width="100" height="50" fill="#ff0000"/></svg>';
  const expected =
    '<svg xmlns="http://www.w3.org/2000/svg"><path fill="red" d="M0 0h100v50H0z"/></svg>';
  expect(await run(source)).toEqual({ exitCode: 0, stdout: expected, stderr: "", file: source });
  expect(await run(source, ["input.svg", "--multipass", "--quiet"])).toEqual({
    exitCode: 0,
    stdout: "",
    stderr: "",
    file: expected
  });
});

test("preserves text, precision and pretty printing with the published optimizer", async () => {
  const source =
    '<svg><!-- comment --><metadata>unused</metadata><text x="1.23456">Hello <tspan>world</tspan>!</text></svg>';
  expect(await run(source, ["-p", "2", "--pretty", "--indent", "4"])).toEqual({
    exitCode: 0,
    stderr: "",
    file: source,
    stdout: '<svg>\n    <text x="1.23">Hello <tspan>world</tspan>!</text>\n</svg>\n'
  });
});

test("rejects malformed SVG and resource limits without overwriting input", async () => {
  for (const source of [
    "<svg><g></svg>",
    "<svg><text>&unknown;</text></svg>",
    '<!DOCTYPE svg [<!ENTITY custom "expanded">]><svg><text>&custom;</text></svg>',
    `<svg>${"<g>".repeat(256)}${"</g>".repeat(256)}</svg>`
  ]) {
    const result = await run(source, ["input.svg"]);
    expect(result).toMatchObject({ exitCode: 1, stdout: "", file: source });
    expect(result.stderr).toContain("svgo:");
  }
  for (const limits of [{ maxInputBytes: 1 }, { maxOutputBytes: 1 }]) {
    const result = await run("<svg/>", [], { limits });
    expect(result).toMatchObject({ exitCode: 1, stdout: "", file: "<svg/>" });
    expect(result.stderr).toContain("byte limit exceeded");
  }
  const controller = new AbortController(),
    reason = new Error("stop SVG");
  registerYieldCheckpoint(controller.signal, () => controller.abort(reason));
  await expect(run("<svg/>", [], {}, controller.signal)).rejects.toBe(reason);
});

test("retains attribution in string input and repeated in-place optimization", async () => {
  const source = '<!-- ordinary --><!--! Artist 2026 --><svg><!--! License --><circle r="4"/><!-- ordinary --></svg>';
  const expected = '<!--! Artist 2026--><svg><!--! License--><circle r="4"/></svg>';
  expect(await run(source, ["-s", source])).toEqual({
    exitCode: 0, stdout: expected, stderr: "", file: source
  });
  const first = await run(source, ["input.svg", "--quiet"]);
  expect(first).toEqual({ exitCode: 0, stdout: "", stderr: "", file: expected });
  expect(await run(first.file, ["input.svg", "--multipass", "--quiet"])).toEqual(first);
});
