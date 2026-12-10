import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { runPdftotextCli } from "safe-bash-command-pdftotext";
import { runQpdfCli } from "safe-bash-command-qpdf";
import { createPdftoppmCommand, runPdftoppmCli, runPdftoppmCliSync } from "./index.js";

const input = readFileSync(new URL("../../pdf-ast/src/fixtures/pdfjs-issue10084_reduced.pdf", import.meta.url));
const argv = ["-r", "150", "-png", "-singlefile", "/input.pdf", "/page"];
afterEach(() => vi.restoreAllMocks());

it("repairs CFF stems silently across render/text APIs while preserving caller diagnostics", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  const files = new Map<string, Uint8Array>([["/input.pdf", input]]);
  expect(runPdftoppmCliSync(argv, files)).toMatchObject({ exitCode: 0, stderr: "" });
  const expected = files.get("/page.png")!;
  const bitmap = decodePng(expected);
  expect([bitmap.width, bitmap.height]).toEqual([596, 175]);
  expect(bitmap.data.some((value, index) => index % 4 !== 3 && value < 128)).toBe(true);

  // Separate invocations overlap with a genuine structural warning from qpdf.
  await Promise.all([
    (async () => {
      const result = await runPdftotextCli(["-layout", "/input.pdf", "-"], new Map([["/input.pdf", input]]));
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      expect(result.output.trim()).toBe("abcdefg");
    })(),
    (async () => {
      const concurrent = new Map<string, Uint8Array>([["/input.pdf", input]]);
      expect(await runPdftoppmCli(argv, concurrent)).toMatchObject({ exitCode: 0, stderr: "" });
      expect(concurrent.get("/page.png")).toEqual(expected);
    })(),
    (async () => {
      const result = await runQpdfCli(["--check", "/input.pdf"], new Map([["/input.pdf", input]]));
      expect(result.exitCode).toBe(3);
      expect(result.stderr).toContain("Reported number of objects does not match cross-reference table");
    })(),
  ]);

  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.pdf", input);
  const argumentValues = createCommandArguments(argv);
  const stderr: Uint8Array[] = [];
  const result = await createPdftoppmCommand().execute({
    command: "pdftoppm", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(bytes); } },
  });
  expect(result.exitCode).toBe(0);
  expect(stderr).toEqual([]);
  expect(await readFuseFile(fs, "/page.png")).toEqual(expected);
  expect(warn).not.toHaveBeenCalled();
  expect(info).not.toHaveBeenCalled();
});
