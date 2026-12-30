import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { meshBounds, meshVolume } from "./mesh.js";

async function imported(svg: string, options = "") {
  const evaluation = await evaluateScad(`linear_extrude(1)import("shape.svg"${options});`);
  const geometry = await buildGeometry(evaluation.scene, { readFile: async () => new TextEncoder().encode(svg) });
  if (geometry?.dimension !== 3) throw new Error("Expected extruded SVG");
  return geometry;
}

test("imports SVG view boxes, physical dimensions and centered geometry", async () => {
  const svg = '<svg width="20mm" height="10mm" viewBox="0 0 20 10"><rect x="2" y="3" width="4" height="2"/></svg>';
  const mesh = await imported(svg);
  expect(meshVolume(mesh)).toBeCloseTo(8,8);
  expect(meshBounds(mesh)).toEqual({min:[2,5,0],max:[6,7,1]});
  const centered = await imported(svg, ',center=true');
  expect(meshBounds(centered)).toEqual({min:[-2,-1,0],max:[2,1,1]});
  const pixels = await imported('<svg width="20" height="10"><rect x="2" y="3" width="4" height="2"/></svg>');
  expect(meshBounds(pixels).min[1]).toBeCloseTo(10 * 25.4 / 72 - 5,7);
  expect(meshVolume(pixels)).toBeCloseTo(8,8);
});

test("imports transformed SVG paths with holes and selects ids", async () => {
  const svg = '<svg width="20mm" height="20mm" viewBox="0 0 20 20"><g transform="translate(2,3)"><path id="ring" fill-rule="evenodd" d="M0 0H10V10H0Z M2 2v6h6v-6z"/></g><rect x="15" y="15" width="2" height="2"/></svg>';
  const mesh = await imported(svg, ',id="ring"');
  expect(meshVolume(mesh)).toBeCloseTo(64,8);
  expect(meshBounds(mesh)).toEqual({min:[2,7,0],max:[12,17,1]});
});

test("bounds SVG parsing and does not fetch external entities or use references", async () => {
  await expect(imported('<!DOCTYPE svg [<!ENTITY file SYSTEM "file:///secret">]><svg>&file;</svg>')).rejects.toThrow('entity');
  await expect(imported('<svg><use href="https://example.test/shape.svg#part"/></svg>')).rejects.toThrow('external');
  await expect(imported('<svg><g></svg>')).rejects.toThrow('XML');
});

test("imports SVG strokes with line caps and miter joins", async () => {
  for(const [cap,area] of [["butt",20],["square",24]] as const) {
    const mesh=await imported(`<svg width="20mm" height="20mm"><path fill="none" stroke="black" stroke-width="2" stroke-linecap="${cap}" d="M2 5H12"/></svg>`);
    expect(meshVolume(mesh)).toBeCloseTo(area,8);
  }
  const corner=await imported('<svg width="20mm" height="20mm"><path fill="none" stroke="black" stroke-width="2" d="M2 2H12V12"/></svg>');
  expect(meshVolume(corner)).toBeCloseTo(40,8);
  const rounded=await imported('<svg><path stroke-width="12" stroke-linecap="round" d="M2 5H12"/></svg>');
  expect(meshVolume(rounded)).toBeCloseTo(120+36*3.133305164231654,8);
});

test("imports SVG curves using native tessellation and internal use transforms", async () => {
  const curve=await imported('<svg width="20mm" height="20mm"><path d="M0 0C0 10 10 10 10 0Z"/></svg>');
  expect(meshVolume(curve)).toBeCloseTo(59.75025,8);
  const use=await imported('<svg width="20mm" height="20mm"><defs><rect id="box" width="2" height="3"/></defs><use href="#box" x="4" y="5" transform="scale(2)"/></svg>');
  expect(meshBounds(use)).toEqual({min:[8,4,0],max:[12,10,1]});
});

test("uses OpenSCAD's closed-path filling, open-path strokes and missing viewport dimensions", async () => {
  const closed=await imported('<svg><path fill="none" fill-rule="nonzero" d="M0 0H10V10H0Z M2 2H8V8H2Z"/></svg>');
  expect(meshVolume(closed)).toBeCloseTo(64,8);
  const open=await imported('<svg><path d="M0 0H10V10"/></svg>');
  expect(meshVolume(open)).toBeCloseTo(20,8);
  const box=await imported('<svg viewBox="0 0 20 10"><rect x="2" y="3" width="4" height="2"/></svg>');
  expect(meshVolume(box)).toBeCloseTo(8*(25.4/72)**2,8);
  const percent=await imported('<svg width="50%" height="50%" viewBox="0 0 20 10"><rect x="2" y="3" width="4" height="2"/></svg>');
  expect(meshVolume(percent)).toBeCloseTo(2*(25.4/72)**2,8);
  const rounded=await imported('<svg><rect width="100" height="50" rx="5"/></svg>');
  expect(meshVolume(rounded)).toBeCloseTo(4978.14168,3);
  const bevel=await imported('<svg><path stroke-width="2" stroke-linejoin="bevel" d="M2 2H12V12"/></svg>');
  expect(meshVolume(bevel)).toBeCloseTo(39.8284271,6);
});

test("bounds SVG reference expansion and curve subdivisions", async () => {
  const scene=(await evaluateScad('import("shape.svg",$fn=1000000);')).scene;
  await expect(buildGeometry(scene,{maxVertices:1000,readFile:async()=>new TextEncoder().encode('<svg><circle r="2"/></svg>')})).rejects.toThrow("vertex limit");
  await expect(imported('<svg><defs><g id="loop"><use href="#loop"/></g></defs><use href="#loop"/></svg>')).rejects.toThrow("Recursive SVG");
  await expect(imported('<svg><circle r="2"/></svg>',',$fn=0/0')).rejects.toThrow("finite");
});
