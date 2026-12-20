import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { decodePng } from "@poe-code/pdf-ast";
import { createRsvgConvertCommand } from "./index.js";

const source = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="8"><rect width="12" height="8" fill="red"/></svg>';
async function run(args: string[], fs = createMemoryFuseFileSystem()) {
  const stdout: Uint8Array[] = [];
  let stderr = "";
  const result = await createRsvgConvertCommand().execute({
    command: "rsvg-convert", args: createCommandArguments(args).args,
    fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(source),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  return { ...result, stdout, stderr };
}

// Debian librsvg 2.54.7: each exits 1 with "invalid float literal" and no PNG.
test.each([
  ["-z", "0x2"], ["-z", "0b10"], ["-z", "0o2"], ["-z", " 2"], ["-z", "2 "],
  ["-d", "0x60"], ["-d", " 96"], ["-d", "96 "],
  ...["-x", "-y", "-p", "-d", "-z"].flatMap(option =>
    ["0x1", "0b1", "0o1", " 1", "1 "].map(value => [option, value]))
])("rejects recorded non-decimal scalar %s %j", async (option, value) => {
  expect(await run([option!, value!])).toEqual({
    exitCode: 1, stdout: [], stderr: `rsvg-convert: invalid value for ${option}\n`
  });
});

test.each([
  "\t1", "1\n", "\u00a01", "1\u00a0", "0X1", "0B1", "0O1", "1px", "1_0",
  ".", "+", "1e", "1e+", "1e-", ".e1", "1.2.3", "1e1.0", "1e1e0",
  "0", "-1", "1e999", "1e-999", "NaN", "Infinity", "inf",
  `1.${"0".repeat(100_000)}x`
])("rejects malformed or out-of-range scalar %# without replacing output", async value => {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("original");
  await writeFuseFile(fs, "/result.png", original);
  expect(await run(["--zoom", value, "-o", "result.png"], fs)).toEqual({
    exitCode: 1, stdout: [], stderr: "rsvg-convert: invalid value for --zoom\n"
  });
  expect(await readFuseFile(fs, "/result.png")).toEqual(original);
});

test.each([
  ["+1", 12, 8], ["1.", 12, 8], ["1.5", 18, 12], ["1e0", 12, 8],
  [".5", 6, 4], ["+.5", 6, 4], ["01", 12, 8], ["1.e0", 12, 8],
  ["1E+0", 12, 8], ["10e-1", 12, 8]
] as const)("renders decimal zoom %s", async (value, width, height) => {
  const result = await run(["-z", value]);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const image = decodePng(result.stdout[0]!);
  expect([image.width, image.height]).toEqual([width, height]);
});

test.each([
  ["-x", "--x-zoom"], ["-y", "--y-zoom"], ["-z", "--zoom"],
  ["-d", "--dpi-x"], ["-p", "--dpi-y"]
])("validates attached and long scalar aliases %s %s", async (short, long) => {
  for (const [args, option] of [[[`${short}0x1`], short], [[`${long}=0x1`], long]] as const) {
    expect(await run([...args])).toEqual({
      exitCode: 1, stdout: [], stderr: `rsvg-convert: invalid value for ${option}\n`
    });
  }
  expect(await run([`${long}=+1`])).toMatchObject({ exitCode: 0, stderr: "" });
});

test("preserves the separate length parser's whitespace and units", async () => {
  const result = await run(["--width", " 6px "]);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const image = decodePng(result.stdout[0]!);
  expect([image.width, image.height]).toEqual([6, 4]);
});

// Recorded Debian librsvg 2.54.7: each length fails with exit 1 and no PNG.
test.each(["-w", "-h", "--left", "--top"])("rejects nondecimal and internally spaced lengths for %s", async option => {
  for (const value of ["0xc", "0b1100", "0o14", "12 px"]) {
    const result = await run([option, value]);
    expect(result).toEqual({ exitCode: 1, stdout: [], stderr: `rsvg-convert: Unsupported SVG length ${value}\n` });
  }
});

test.each(["--width=0xc", "-h0b1100", "--left=0o14", "--top=12 px", "--page-width=12 px", "--page-height=0xc"])("preserves existing output for invalid length %s", async option => {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("original");
  await writeFuseFile(fs, "/result.png", original);
  const page = option.startsWith("--page-width") ? ["--page-height=8"]
    : option.startsWith("--page-height") ? ["--page-width=12"] : [];
  const result = await run([...page, option, "-o", "result.png"], fs);
  expect(result).toMatchObject({ exitCode: 1, stdout: [] });
  expect(result.stderr).toContain("Unsupported SVG length");
  expect(await readFuseFile(fs, "/result.png")).toEqual(original);
});

test.each(["1.2e1px", "+12", "12", " 12px "])("renders valid decimal width %j", async value => {
  const result = await run(["--width", value]);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const image = decodePng(result.stdout[0]!);
  expect([image.width, image.height]).toEqual([12, 8]);
});
