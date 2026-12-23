import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import recorded from "./fits-identify-scenes.json" with { type: "json" };
import { runIdentifyCli, runIdentifyCliSync } from "./index.js";

it.each(["sync", "retained"] as const)("preserves requested FITS selectors in %s identify summaries", async mode => {
  const bytes = new Uint8Array(5760);
  bytes.set(new TextEncoder().encode(recorded.cards.map(card => card.padEnd(80)).join("").padEnd(2880)));
  bytes.set(recorded.pixels, 2880);
  const files = new Map([["/cube.fits", bytes]]);
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/cube.fits", bytes);

  for (const { args, summaries } of recorded.cases) {
    const result = mode === "sync" ? runIdentifyCliSync(args, files) : await runIdentifyCli(args, { filesystem, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(result.stdout.trimEnd().split("\n").map(line => line.split(" ").slice(0, -2).join(" ").replaceAll("/cube.fits", "cube.fits"))).toEqual(summaries);
  }

  const args = ["+ping", "-format", "%M|%i|%s\\n", "/cube.fits[2,0]"];
  const formatted = mode === "sync" ? runIdentifyCliSync(args, files) : await runIdentifyCli(args, { filesystem, cwd: "/" });
  expect(formatted).toEqual({
    exitCode: 0,
    stdout: "/cube.fits[2,0]|/cube.fits|2\n/cube.fits[2,0]|/cube.fits|0\n",
    stderr: ""
  });
});
