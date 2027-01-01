import { expect, test } from "vitest";
import { exportHtml, type Mesh } from "./index.js";

const crossing: Mesh = { dimension: 3, vertices: [[-2,-2,-2],[2,-2,2],[2,2,2],[-2,2,-2],[-2,-2,2],[2,-2,-2],[2,2,-2],[-2,2,2]], faces: [{vertices:[0,1,2,3],color:[1,0,0,.5]},{vertices:[4,5,6,7],color:[0,0,1,.5]}] };

test("embeds a split surface tree for view-dependent translucent ordering", async () => {
  const html = await exportHtml(crossing), start = html.indexOf('>',html.indexOf('<script id="model"'))+1;
  const data = JSON.parse(html.slice(start,html.indexOf('</script>',start)));
  const translucent = data.ranges.filter((range: {kind:string}) => range.kind === "translucent");
  expect(translucent).toHaveLength(1);
  expect(translucent[0].tree.length).toBeGreaterThan(1);
  expect(translucent[0].count).toBeGreaterThan(12);
  expect(translucent[0].tree.reduce((sum:number,node:{count:number})=>sum+node.count,0)).toBe(translucent[0].count);
  // Inspect actual serialized points: every child's triangles must remain on
  // the corresponding side of each ancestor, including split intersections.
  const chunks = data.vertices.map((s:string)=>Uint8Array.from(atob(s),c=>c.charCodeAt(0)));
  const raw = await new Response(new Blob(chunks).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  const view = new DataView(raw), tree = translucent[0].tree;
  const pending = [{index:0,constraints:[] as {normal:number[];distance:number;sign:number}[]}];
  while(pending.length){
    const {index,constraints}=pending.pop()!,node=tree[index];
    for(let i=node.start;i<node.start+node.count;i++)for(const constraint of constraints){
      const distance=constraint.normal.reduce((sum,value,axis)=>sum+value*view.getFloat32(i*40+axis*4,true),0)-constraint.distance;
      expect(distance*constraint.sign).toBeGreaterThanOrEqual(-1e-6);
    }
    for(const [key,sign]of [["front",1],["back",-1]] as const)if(node[key]!==undefined)pending.push({index:node[key],constraints:[...constraints,{normal:node.normal,distance:node.distance,sign}]});
  }
});

test("keeps opaque geometry out of the transparency tree", async () => {
  const mesh={...crossing,faces:crossing.faces.map(face=>({...face,color:[1,0,0,1] as [number,number,number,number]}))};
  expect(await exportHtml(mesh)).not.toContain('"tree":');
});

test("bounds surface partitioning and preserves cancellation", async () => {
  await expect(exportHtml(crossing,{maxVertices:5})).rejects.toThrow("vertex limit");
  const reason = new Error("stop transparency");
  await expect(exportHtml(crossing,{signal:AbortSignal.abort(reason)})).rejects.toBe(reason);
});
