import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { exportGeometry } from "./export.js";
import { meshBounds, meshVolume } from "./mesh.js";

async function scene(source: string) { return (await evaluateScad(source,{filename:"/models/main.scad"})).scene; }

test("imports STL, OFF and OBJ assets through the explicit filesystem callback", async () => {
  const original = await buildGeometry(await scene("cube([2,3,4]);"));
  if (!original) throw new Error("Expected cube");
  for (const format of ["stl","asciistl","off","obj"] as const) {
    const bytes = await exportGeometry(original,{format});
    const filename = format === "asciistl" ? "cube.stl" : `cube.${format}`;
    const paths: string[] = [];
    const imported = await buildGeometry(await scene(`translate([1,2,3]) import("${filename}");`),{readFile:async path=>{paths.push(path);return bytes;}});
    expect(paths).toEqual([`/models/${filename}`]);
    if (imported?.dimension !== 3) throw new Error("Expected solid");
    expect(meshVolume(imported)).toBeCloseTo(24,8);
    expect(meshBounds(imported)).toEqual({min:[1,2,3],max:[3,5,7]});
  }
});

test("imports colored OFF faces and negative OBJ indices", async () => {
  const off="OFF\n4 4 0\n0 0 0\n1 0 0\n0 1 0\n0 0 1\n3 0 2 1 255 0 0\n3 0 1 3 255 0 0\n3 0 3 2 255 0 0\n3 1 2 3 255 0 0\n";
  const obj="v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\nf -4 -2 -3\nf -4 -3 -1\nf -4 -1 -2\nf -3 -2 -1\n";
  for (const [format,text] of [["off",off],["obj",obj]]) {
    const result=await buildGeometry(await scene(`import("part.${format}");`),{readFile:async()=>new TextEncoder().encode(text)});
    if(result?.dimension!==3)throw new Error("Expected solid");
    expect(meshVolume(result)).toBeCloseTo(1/6,8);
  }
});

test("bounds and cancels asset loading and does not fall back to host files", async () => {
  const nodes=await scene('import("missing.stl");');
  await expect(buildGeometry(nodes)).rejects.toThrow("readFile");
  await expect(buildGeometry(nodes,{readFile:async()=>new Uint8Array(101),maxAssetBytes:100})).rejects.toThrow("asset byte limit");
  const denied=Object.assign(new Error("denied"),{code:"EACCES"});
  await expect(buildGeometry(nodes,{readFile:async()=>{throw denied;}})).rejects.toBe(denied);
  const controller=new AbortController(),reason=new Error("cancel import");
  const pending=buildGeometry(nodes,{signal:controller.signal,readFile:()=>new Promise(()=>{})});
  controller.abort(reason);await expect(pending).rejects.toBe(reason);
});
