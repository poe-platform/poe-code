import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, mkdirFusePath, readFuseFile, toByteSource, writeFuseFile } from "safe-bash-contracts";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "openscad-engine";
import { createOpenScadCommand, type OpenScadCommandsOptions } from "./index.js";

const source = 'h=dxf_dim(file="drawing.dxf",name="height");p=dxf_cross(file="drawing.dxf",layer="center");translate(p)cube([2,3,h]);';
const drawing = [[0,"SECTION"],[2,"ENTITIES"],[0,"DIMENSION"],[1,"height"],[70,1],[13,0],[23,0],[14,3],[24,4],
  [0,"LINE"],[8,"center"],[10,1],[20,1],[11,5],[21,5],[0,"LINE"],[8,"center"],[10,1],[20,5],[11,5],[21,1],
  [0,"ENDSEC"],[0,"EOF"]].flat().join("\n") + "\n";

test.each([false, true])("renders virtual DXF measurements with input limit=%s", async limited => {
  const fs = createMemoryFuseFileSystem(), diagnostics: Uint8Array[] = [];
  const options: OpenScadCommandsOptions = limited ? { limits: { maxInputBytes: source.length + drawing.length - 1 } } : {};
  try {
    await mkdirFusePath(fs, "/models");
    await writeFuseFile(fs, "/models/main.scad", new TextEncoder().encode(source));
    await writeFuseFile(fs, "/models/drawing.dxf", new TextEncoder().encode(drawing));
    const result = await createOpenScadCommand(options).execute({ command: "openscad",
      args: createCommandArguments(["models/main.scad", "-o", "out.off", "-o", "out.html", "-o", "out.png", "--imgsize=32,32"]).args,
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { diagnostics.push(bytes.slice()); } } });
    expect(result.exitCode).toBe(limited ? 1 : 0);
    if (limited) {
      expect(new TextDecoder().decode(new Uint8Array(diagnostics.flatMap(bytes => [...bytes])))).toContain("EFBIG");
      await expect(readFuseFile(fs, "/out.off")).rejects.toMatchObject({ code: "ENOENT" });
    } else {
      const geometry = await buildGeometry((await evaluateScad('import("/out.off");')).scene, { readFile: path => readFuseFile(fs, path) });
      if (geometry?.dimension !== 3) throw new Error("Expected the measured cube");
      expect(meshVolume(geometry)).toBeCloseTo(30, 8);
      expect(meshBounds(geometry)).toEqual({ min: [3,3,0], max: [5,6,5] });
      expect(new TextDecoder().decode(await readFuseFile(fs, "/out.html"))).toContain("<canvas");
      expect([...(await readFuseFile(fs, "/out.png")).slice(0,8)]).toEqual([137,80,78,71,13,10,26,10]);
    }
  } finally { await fs.destroy(); }
});
