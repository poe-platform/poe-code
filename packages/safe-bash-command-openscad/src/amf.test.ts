import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { buildGeometry, evaluateScad, meshVolume } from "openscad-engine";
import { createOpenScadCommand } from "./index.js";

test("imports an exported AMF through the command filesystem into solids, PNG and HTML", async () => {
  const fs = createMemoryFuseFileSystem(), encoder = new TextEncoder();
  await writeFuseFile(fs, "/source.scad", encoder.encode("cube([2,3,4]);"));
  await writeFuseFile(fs, "/model.scad", encoder.encode('import("part.amf");'));
  const errors: Uint8Array[] = [], command = createOpenScadCommand();
  const context = { command: "openscad", cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } } };
  const exported = await command.execute({ ...context, args: createCommandArguments(["source.scad", "-o", "part.amf"]).args });
  expect(exported.exitCode).toBe(0);
  const imported = await command.execute({ ...context, args: createCommandArguments([
    "model.scad", "-o", "model.off", "-o", "model.png", "-o", "model.html", "--imgsize=32,24", "-d", "model.d"
  ]).args });
  expect(imported.exitCode, new TextDecoder().decode(new Uint8Array(errors.flatMap(bytes => [...bytes])))).toBe(0);
  const model = await buildGeometry((await evaluateScad('import("model.off");')).scene, { readFile: path => readFuseFile(fs, "/" + path) });
  if (model?.dimension !== 3) throw new Error("Expected imported solid");
  expect(meshVolume(model)).toBeCloseTo(24, 8);
  expect([...await readFuseFile(fs, "/model.png")].slice(0, 8)).toEqual([137,80,78,71,13,10,26,10]);
  expect(new TextDecoder().decode(await readFuseFile(fs, "/model.html"))).toContain("<canvas");
  expect(new TextDecoder().decode(await readFuseFile(fs, "/model.d"))).toContain("/part.amf");
  expect(errors).toEqual([]);
});
