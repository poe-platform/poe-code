import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runConvertCli, runIdentifyCli } from "./index.js";
import fixtures from "./identify-coder-properties-fixtures.json" with { type: "json" };

// Encoded fixtures and expected properties captured from ImageMagick 7.1.2.
it.each(fixtures)("reads original coder properties: $name", async fixture => {
  const bytes = Buffer.from(fixture.bytes, "base64");
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/input", bytes);
  for (const input of [new Map([["/input", bytes]]), { filesystem: fs, cwd: "/" }]) {
    for (const ping of [[], ["-ping"]]) {
      expect(await runIdentifyCli([...ping, "-format", fixture.format, "/input"], input))
        .toEqual({ exitCode: 0, stdout: fixture.expected, stderr: "" });
    }
    const properties = fixture.expected.trimEnd().split("\n").map(line => line.slice(0, line.indexOf("=")));
    expect(await runIdentifyCli(["-format", properties.map(key => `%[${key}]\n`).join(""), "/input"], input))
      .toEqual({ exitCode: 0, stdout: fixture.expected.split("\n").map(line => line.slice(line.indexOf("=") + 1)).join("\n"), stderr: "" });
    expect(await runConvertCli(["/input", "-format", fixture.format, "info:"], input))
      .toEqual({ exitCode: 0, stdout: fixture.expected, stderr: "" });
  }
});
