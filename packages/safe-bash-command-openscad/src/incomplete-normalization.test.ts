import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, toByteSource, writeFuseFile } from "safe-bash-contracts";
import { createOpenScadCommand } from "./index.js";
import fixtures from "../../openscad-engine/src/truetype-fixtures.json" with { type: "json" };

// OpenSCAD 2021.01 and 2026.11-RC1 both reject these empty solids.
test.each(["Ạ", "Ạ\u0301"].flatMap(text => [false, true].map(quiet => ({ text, quiet }))))("does not export partial ink for unsupported Nimbus $text (quiet=$quiet)", async ({ text, quiet }) => {
  const fs = createMemoryFuseFileSystem();
  const font = fixtures.find(font => font.name === "NimbusSans-Regular.otf")!;
  await writeFuseFile(fs, "/NimbusSans-Regular.otf", Uint8Array.from(atob(font.base64), character => character.charCodeAt(0)));
  await writeFuseFile(fs, "/main.scad", new TextEncoder().encode(`use <NimbusSans-Regular.otf>;
    linear_extrude(height=1)text("${text}",size=10,font="Nimbus Sans:style=Regular",$fn=16);`));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createOpenScadCommand().execute({ command: "openscad",
    args: createCommandArguments(["main.scad", "-o", "out.off", ...quiet ? ["--quiet"] : []]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout.push(bytes); } }, stderr: { async write(bytes) { stderr.push(bytes); } } });
  expect(result.exitCode).toBe(1);
  expect(stdout).toEqual([]);
  expect(new TextDecoder().decode(new Uint8Array(stderr.flatMap(bytes => [...bytes])))).toBe(quiet ? "" : "openscad: top level object is empty\n");
  await expect(readFuseFile(fs, "/out.off")).rejects.toMatchObject({ code: "ENOENT" });
});
