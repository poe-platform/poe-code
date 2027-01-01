import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, renderImage, exportHtml, type Geometry } from "./index.js";

const camera = { eye: [0,0,100] as [number,number,number], target: [0,0,0] as [number,number,number], up: [0,1,0] as [number,number,number], height: 40 };
const options = { width: 80, height: 60, camera, background: [1,1,1,1] as [number,number,number,number] };
const empty: Geometry = { dimension: 3, vertices: [], faces: [] };

test("draws world axes even for an empty model", async () => {
  const plain = await renderImage(empty, options), axes = await renderImage(empty, { ...options, axes: true });
  expect(plain.pixels.every(value=>value===255)).toBe(true);
  const pixel = (x: number,y: number)=>[...axes.pixels.slice((y*80+x)*4,(y*80+x)*4+3)];
  expect(pixel(65,30)).toEqual([0,0,0]);
  expect(pixel(40,5)).toEqual([0,0,0]);
  expect(pixel(60,10)).toEqual([255,255,255]);
});

test("world axes follow the camera target and are occluded by model surfaces", async () => {
  const geometry = (await buildGeometry((await evaluateScad("cube(10,center=true);")).scene))!;
  const plain = await renderImage(geometry, options), axes = await renderImage(geometry, { ...options, axes: true });
  for (let y=28;y<33;y++) for (let x=38;x<44;x++) {
    const offset = (y*80+x)*4;
    expect(axes.pixels.slice(offset,offset+4)).toEqual(plain.pixels.slice(offset,offset+4));
  }
  const moved = await renderImage(empty,{ ...options, axes:true, camera:{...camera,eye:[10,0,100],target:[10,0,0]} });
  expect([...moved.pixels.slice((5*80+25)*4,(5*80+25)*4+3)]).toEqual([0,0,0]);
});

test.each([renderImage, exportHtml])("validates axes and accounts for guide drawing", async render => {
  await expect(render(empty,{axes:"yes" as unknown as boolean})).rejects.toThrow("axes must be a boolean");
  await expect(render(empty,{...options,axes:true,maxOperations:1})).rejects.toThrow("operation limit");
});


test("distinguishes negative dashed axes from positive solid axes", async () => {
  const image = await renderImage(empty,{...options,axes:true,width:320,height:240});
  const black = (start: number, end: number) => Array.from({length:end-start},(_,index)=>image.pixels[(120*320+start+index)*4]===0).filter(Boolean).length;
  expect(black(170,300)).toBe(130);
  expect(black(20,150)).toBeGreaterThan(20);
  expect(black(20,150)).toBeLessThan(80);
});

test("supports translucent axis colors on dark backgrounds", async () => {
  const image = await renderImage(empty,{...options,axes:true,background:[0,0,0,1],axesColor:[1,1,1,0.5]});
  expect([...image.pixels.slice((30*80+65)*4,(30*80+65)*4+4)]).toEqual([128,128,128,255]);
});

test.each([renderImage,exportHtml])("rejects invalid axis colors", async render => {
  await expect(render(empty,{axes:true,axesColor:[NaN,0,0,1]})).rejects.toThrow("axesColor must be finite RGBA");
});
