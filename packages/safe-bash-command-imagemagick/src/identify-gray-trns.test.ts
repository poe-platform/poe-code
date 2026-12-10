import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";
import fixtures from "./identify-gray-trns-fixtures.json" with { type: "json" };

// Native ImageMagick Q16-HDRI results for PDFium's bug_1430333_expected_skia.pdf.0.png
// at a84323421e94f484faca52dd9d027934eba42ab8, with transparency and encoding controls.
const format = "%[mean]|%[median]|%[standard-deviation]|%[kurtosis]|%[skewness]|%[entropy]|%[fx:mean]|%[colorspace]|%[channels]";

for (const route of ["command", "sync", "buffered", "retained"] as const) {
  for (const command of ["identify", "magick"] as const) {
    it.each(fixtures)(`${command} ${route}: reports logical gray channels for $name`, async ({ png, formatted, statistics }) => {
      const bytes = Buffer.from(png, "base64"), fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/input.png", bytes);
      const files = new Map([["/input.png", bytes]]);
      for (const verbose of [false, true]) {
        const options = verbose ? ["-verbose"] : ["-format", format];
        const args = command === "identify" ? [...options, "/input.png"] : ["/input.png", ...options, "info:"];
        let stdout = "", stderr = "";
        const argumentValues = createCommandArguments(args);
        const result = route === "command"
          ? await (command === "identify" ? createIdentifyCommand() : createMagickCommand()).execute({
            command, args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(data) { stdout += new TextDecoder().decode(data); } },
            stderr: { async write(data) { stderr += new TextDecoder().decode(data); } }
          })
          : route === "sync" ? (command === "identify" ? runIdentifyCliSync : runMagickCliSync)(args, files)
            : await (command === "identify" ? runIdentifyCli : runMagickCli)(args, route === "retained" ? { filesystem: fs, cwd: "/" } : files);
        if ("stdout" in result) { stdout = result.stdout; stderr = result.stderr; }
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        if (verbose) {
          expect(stdout).toContain(statistics);
          if (formatted.includes("|Gray|")) {
            expect(stdout).not.toContain("    Red:");
            expect(stdout).not.toContain("    Overall:");
          }
        } else expect(stdout).toBe(formatted);
      }
      expect(await readFuseFile(fs, "/input.png")).toEqual(new Uint8Array(bytes));
    });
  }
}

for (const retained of [false, true]) {
  it(`preserves pixels and explicit sRGB conversion (retained=${retained})`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map<string, Uint8Array>();
    for (const fixture of fixtures) {
      const bytes = Buffer.from(fixture.png, "base64");
      files.set("/" + fixture.name + ".png", bytes);
      await writeFuseFile(fs, "/" + fixture.name + ".png", bytes);
    }
    const input = retained ? { filesystem: fs, cwd: "/" } : files;
    for (const name of ["white-key", "explicit-alpha", "srgb-alpha"]) {
      expect(await runMagickCli(["/" + name + ".png", "-depth", "16", "rgba:/" + name + ".rgba"], input))
        .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    }
    const read = async (name: string) => retained ? readFuseFile(fs, "/" + name + ".rgba") : files.get("/" + name + ".rgba");
    expect(await read("white-key")).toEqual(await read("explicit-alpha"));
    expect(await read("white-key")).toEqual(await read("srgb-alpha"));
    expect(await runMagickCli(["/white-key.png", "-colorspace", "sRGB", "-format", format.split("|").slice(0, 8).join("|"), "info:"], input))
      .toEqual({ exitCode: 0, stderr: "", stdout: fixtures.find(fixture => fixture.name === "srgb-alpha")!.formatted.split("|").slice(0, 8).join("|") });
  });
}
