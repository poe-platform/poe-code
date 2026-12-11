import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runConvertCliSync } from "./index.js";

// Native: magick 'xc:#20408070' 'xc:#90a0b0c0' +append -strip PNG32:-
const input = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVQI12NUcGgoKEgwCAAAC5ICopdym6wAAAAASUVORK5CYII=", "base64");

it("magick rejects an unknown FX function without replacing an existing output", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const original = new TextEncoder().encode("keep");
  await writeFuseFile(fs, "/input.png", input);
  await writeFuseFile(fs, "/out.png", original);
  let stderr = "";
  const result = await createMagickCommand().execute({
    command: "magick",
    args: createCommandArguments(["input.png", "-channel", "R", "-fx", "bogus(u)", "out.png"]).args,
    cwd: "/", env: {}, fs:fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
  });
  expect(result.exitCode).toBe(1);
  expect(stderr).toContain("Unknown FX function: bogus");
  expect(await readFuseFile(fs, "/out.png")).toEqual(original);
});

  it.each(["bogus(u)", "unknown(u,0)", "abs(bogus(u))", "1 ? u : bogus(u)"])(`rejects unknown FX functions before overwriting output (sync): %s`, async expression => {
    const original = new TextEncoder().encode("keep");
    const files = new Map([["/input.png", input], ["/out.png", original]]);

    const options = ["-channel", "R", "-fx", expression];
    const args = ["/input.png", ...options, "/out.png"];
    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Unknown FX function");
    expect(files.get("/out.png"))
      .toEqual(original);
  });

  it.each(["u", "abs(u)"])(`preserves valid FX pixels and unselected channels (sync): %s`, async expression => {
    const files = new Map([["/input.png", input]]);

    const options = ["-channel", "R", "-fx", expression];
    const args = ["/input.png", ...options, "/out.png"];
    const result = runConvertCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const output = files.get("/out.png")!;
    expect(Buffer.from(decodeImage(output).data).toString("hex")).toBe("2040807090a0b0c0");
  });
