import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { decodePng } from "@poe-code/pdf-ast";
import { createRsvgConvertCommand } from "./index.js";

const source = '<svg width="16" height="16"><defs><clipPath id="clip"><rect width="8" height="16"/></clipPath></defs><path d="M2 8a6 6 0 1 0 12 0a6 6 0 1 0-12 0" fill="red" clip-path="url(#clip)"/></svg>';

test.each([false, true])("converts artwork or preserves the existing output when bounded (limit=%s)", async limited => {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("existing output");
  await writeFuseFile(fs, "/drawing.png", original);
  let stderr = "";
  const stdout: Uint8Array[] = [];
  const result = await createRsvgConvertCommand({ limits: { maxPixels: limited ? 100 : 256 } }).execute({
    command: "rsvg-convert", args: createCommandArguments(["-o", "drawing.png"]).args,
    fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(source),
    stdout: { async write(bytes) { stdout.push(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  expect(stdout).toEqual([]);
  expect(result.exitCode).toBe(limited ? 1 : 0);
  const bytes = await readFuseFile(fs, "/drawing.png");
  if (limited) {
    expect(stderr).toContain("pixel limit");
    expect(bytes).toEqual(original);
  } else {
    expect(stderr).toBe("");
    const image = decodePng(bytes);
    expect([...image.data.slice((8 * 16 + 4) * 4, (8 * 16 + 4) * 4 + 4)]).toEqual([255, 0, 0, 255]);
    expect([...image.data.slice((8 * 16 + 12) * 4, (8 * 16 + 12) * 4 + 4)]).toEqual([0, 0, 0, 0]);
  }
});
