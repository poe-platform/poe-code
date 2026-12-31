import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { buildGeometry, evaluateScad, exportGeometry } from "openscad-engine";
import { createOpenScadCommand } from "./index.js";

test.each([false, true])("exports Cornfield cut faces through the command, streams=%s", async streams => {
  const source = "difference(){cube([4,5,6]);translate([1,1,-1])cube([2,3,8]);}";
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [];
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode(source));
  const result = await createOpenScadCommand().execute({ command: "openscad",
    args: createCommandArguments(streams ? ["-", "-o", "-", "--export-format=wrl"] : ["model.scad", "-o", "out.wrl"]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(source),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write() {} } });
  expect(result.exitCode).toBe(0);
  const bytes = streams ? new Uint8Array(stdout.flatMap(chunk => [...chunk])) : await readFuseFile(fs, "/out.wrl");
  const output = new TextDecoder().decode(bytes);
  expect(output).toContain("0.615686 0.796078 0.317647");
  expect(output).toContain("colorIndex [");
  const geometry = await buildGeometry((await evaluateScad(source)).scene);
  if (!geometry) throw new Error("Expected geometry");
  expect(bytes).toEqual(await exportGeometry(geometry, { format: "wrl" }));
  expect(new TextDecoder().decode(await readFuseFile(fs, "/model.scad"))).toBe(source);
});
