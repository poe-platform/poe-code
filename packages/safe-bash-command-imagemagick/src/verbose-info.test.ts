import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast/portable";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const route of ["sync", "map", "sdk", "command"] as const) {
  it.each([
    { name: "final stdout", output: ["info:"] },
    { name: "explicit stdout", output: ["info:-"] },
    { name: "final file", output: ["info:report.txt"], file: true },
    { name: "inline identify", output: ["-identify", "null:"] },
    { name: "inline stdout", output: ["-write", "info:", "null:"] },
    { name: "inline file", output: ["-write", "info:report.txt", "null:"], file: true },
    { name: "plus write", output: ["+write", "info:report.txt", "null:"], file: true },
    { name: "custom format", output: ["-format", "%w:%h;", "info:"], expected: "2:1;2:1;" },
    { name: "inline custom format", output: ["-format", "%w:%h;", "-identify", "null:"], expected: "2:1;2:1;" },
    { name: "empty custom format", output: ["-format", "", "info:"], expected: "" },
    { name: "verbose reset", output: ["+verbose", "info:"], summary: true },
    { name: "inline verbose reset", output: ["+verbose", "-identify", "null:"], summary: true }
  ])(`reports verbose pipeline images through ${route}: $name`, async ({ output, file, expected, summary }) => {
    const files = new Map<string, Uint8Array>(([["/red.png", [255, 0, 0, 255]], ["/blue.png", [0, 0, 255, 255]]] as const).map(([path, pixel]) => [path, encodeImage({
      width: 2, height: 1, data: new Uint8Array([...pixel, ...pixel]), format: "png",
      space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false
    }, { format: "png", pngCoder: "png24" }).data]));
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["/red.png", "/blue.png", "-negate", "-set", "comment", "edited", "-verbose", ...output];
    const retained = route === "sdk" || route === "command";
    let result;
    if (route === "command") {
      const argumentValues = createCommandArguments(args);
      let stdout = "", stderr = "";
      const status = await createMagickCommand().execute({
        command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      result = { ...status, stdout, stderr };
    } else result = route === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const text = file ? new TextDecoder().decode(retained ? await readFuseFile(fs, "/report.txt") : files.get("report.txt")) : result.stdout;
    if (file) expect(result.stdout).toBe("");
    if (expected !== undefined) expect(text).toBe(expected);
    else if (summary) {
      expect(text.trimEnd().split("\n")).toHaveLength(2);
      expect(text).not.toContain("Image:");
    } else {
      const reports = text.split("Image:\n");
      expect(reports).toHaveLength(3);
      expect(reports[0]).toBe("");
      for (const [index, report] of reports.slice(1).entries()) {
        expect(report).toContain(`  Filename: ${index ? "/blue.png" : "/red.png"}\n`);
        expect(report).toContain("  Format: PNG (Portable Network Graphics)\n");
        expect(report).toContain("  Geometry: 2x1+0+0\n");
        expect(report).toContain("  Colorspace: sRGB\n");
        expect(report).toContain("  Type:");
        expect(report).toContain("  Depth:");
        expect(report).toContain("  Channels:");
        expect(report).toContain("  Colors: 1\n");
        expect(report).toContain("  Channel statistics:\n");
        const red = report.split("    Red:\n")[1]!.split("    Green:\n")[0]!;
        expect(red).toContain(index ? "mean: 255 (1)" : "mean: 0 (0)");
        expect(report).toContain("    comment: edited\n");
        expect(report).toContain("    signature:");
      }
      expect(text).not.toContain("\n\nImage:");
    }
    expect((retained ? (await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort() : [...files.keys()].map(path => path.startsWith("/") ? path.slice(1) : path)).sort()).toEqual(file ? ["blue.png", "red.png", "report.txt"] : ["blue.png", "red.png"]);
  });
}
