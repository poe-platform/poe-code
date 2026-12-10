import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftoppmCommand, runPdftoppmCli, runPdftoppmCliSync } from "./index.js";

it.each(["explicit-icc", "explicit-no-intent", "input"])("honors catalog output intent for %s across all rendering routes", async name => {
  const input = readFileSync(new URL(`../../pdf-ast/src/fixtures/verapdf-output-intent-${name}.pdf`, import.meta.url));
  const argv = ["-scale-to", "1000", "-png", "-singlefile", "/input.pdf", "/page"];
  const expected = name === "explicit-no-intent" ? [31, 205, 249] : [118, 203, 247];
  let reference: Uint8Array | undefined;
  for (const run of [runPdftoppmCliSync, runPdftoppmCli, undefined]) {
    const files = new Map([["/input.pdf", input]]);
    let output: Uint8Array;
    if (run) {
      expect(await run(argv, files)).toMatchObject({ exitCode: 0, stderr: "" });
      output = files.get("/page.png")!;
    } else {
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
      const argumentValues = createCommandArguments(argv), stderr: Uint8Array[] = [];
      const result = await createPdftoppmCommand().execute({ command: "pdftoppm", args: argumentValues.args, argumentValues,
        cwd: "/", env: {}, fs: fs, signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(bytes); } } });
      expect(result.exitCode).toBe(0); expect(stderr).toEqual([]);
      output = await readFuseFile(fs, "/page.png");
    }
    const image = decodePng(output), pixel = image.data.slice((155 * image.width + 100) * 4, (155 * image.width + 100) * 4 + 3);
    expected.forEach((value, channel) => expect(Math.abs(pixel[channel]! - value), `${run?.name ?? "command"}: ${pixel}`).toBeLessThanOrEqual(2));
    if (reference) expect(output).toEqual(reference);
    reference = output;
  }
});
