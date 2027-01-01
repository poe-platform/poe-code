import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

const roundedBox = "$fn=50; module rounded(x,y,z) { minkowski() { cube([x-.5,y-.5,z-.5]); translate([.25,.25,.25]) sphere(.25); } }";

test("keeps every rounded-box hull face oriented away from its interior", async () => {
  const mesh = await buildGeometry((await evaluateScad(roundedBox + "rounded(1,76,8.85);")).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected mesh");
  const center = [.5,38,4.425];
  for (const face of mesh.faces) {
    const a = mesh.vertices[face.vertices[0]!]!;
    for(let i=1;i+1<face.vertices.length;i++){
      const b=mesh.vertices[face.vertices[i]!]!.map((n,j)=>n-a[j]!),c=mesh.vertices[face.vertices[i+1]!]!.map((n,j)=>n-a[j]!);
      const normal=[b[1]!*c[2]!-b[2]!*c[1]!,b[2]!*c[0]!-b[0]!*c[2]!,b[0]!*c[1]!-b[1]!*c[0]!];
      expect(normal.reduce((sum,n,j)=>sum+n*(center[j]!-a[j]!),0)).toBeLessThanOrEqual(1e-10);
    }
  }
});

test("unites crossing rounded boxes without leaving open boundary edges", async () => {
  const mesh = await buildGeometry((await evaluateScad(roundedBox + "rounded(1,15,52.15); translate([0,-31,21.15]) rounded(1,76,8.85);")).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected mesh");
  const edges=new Map<string,number>();
  for(const face of mesh.faces)for(let i=0;i<face.vertices.length;i++){
    const a=face.vertices[i]!,b=face.vertices[(i+1)%face.vertices.length]!,key=`${Math.min(a,b)},${Math.max(a,b)}`;
    edges.set(key,(edges.get(key)??0)+(a<b?1:-1));
  }
  expect([...edges.values()].filter(n=>n!==0)).toEqual([]);
  // Recorded OpenSCAD 2026.11-RC1 Manifold result.
  expect(Math.abs(meshVolume(mesh)/1315.0168198741094-1)).toBeLessThan(1e-5);
});

test("keeps nearly coplanar spherical-cap hulls convex", async () => {
  const mesh=await buildGeometry((await evaluateScad(`$fn=30; hull() {
    for (p=[[-.75,-.75,2],[72.25852961085884,-.75,2],[-.75,122.75,2],[72.25852961085884,122.75,2]])
      translate(p) union() { sphere(2); cylinder(r=2,h=2); }
  }`)).scene);
  if(mesh?.dimension!==3)throw new Error("Expected mesh");
  let maximum=0;
  for(const face of mesh.faces){
    const a=mesh.vertices[face.vertices[0]!]!;let longest=0,normal:number[]|undefined;
    for(let i=1;i+1<face.vertices.length;i++){
      const b=mesh.vertices[face.vertices[i]!]!.map((v,j)=>v-a[j]!),c=mesh.vertices[face.vertices[i+1]!]!.map((v,j)=>v-a[j]!);
      const n=[b[1]!*c[2]!-b[2]!*c[1]!,b[2]!*c[0]!-b[0]!*c[2]!,b[0]!*c[1]!-b[1]!*c[0]!],length=Math.hypot(...n);
      if(length>longest){longest=length;normal=n.map(value=>value/length);}
    }
    if(normal)for(const point of mesh.vertices)maximum=Math.max(maximum,point.reduce((sum,v,j)=>sum+(v-a[j]!)*normal[j]!,0));
  }
  expect(maximum).toBeLessThan(1e-8);
});
