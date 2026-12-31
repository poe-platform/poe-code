import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { renderImage } from "./render.js";
import fixture from "./preview.native.json" with { type: "json" };

const x=55*Math.PI/180,z=25*Math.PI/180;
test.each(fixture.cases)("matches recorded native preview pixels for $name",async ({source,samples})=>{
  const geometry=await buildGeometry((await evaluateScad(source)).scene,{preview:true});
  const image=await renderImage(geometry??{dimension:3,vertices:[],faces:[]},{width:200,height:150,color:[249/255,215/255,44/255,1],cutColor:[157/255,203/255,81/255,1],background:[1,1,229/255,1],
    camera:{eye:[100*Math.sin(z)*Math.sin(x),-100*Math.cos(z)*Math.sin(x),100*Math.cos(x)],target:[0,0,0],up:[-Math.sin(z)*Math.cos(x),Math.cos(z)*Math.cos(x),Math.sin(x)],height:40}});
  for(const {x,y,rgba}of samples){const actual=[...image.pixels.slice((y*200+x)*4,(y*200+x)*4+4)];for(let c=0;c<4;c++)expect(Math.abs(actual[c]!-rgba[c]!),`${x},${y},${c}: ${actual}`).toBeLessThanOrEqual(1);}
});

test("packs distinct model and preview ranges in a self-contained viewer",async()=>{
  const {exportHtml}=await import('./html.js');
  const geometry=(await buildGeometry((await evaluateScad('cube(2);translate([10,0,0])%#cube(2);')).scene,{preview:true}))!;
  const html=await exportHtml(geometry);
  const marker='<script id="model" type="application/json">',start=html.indexOf(marker)+marker.length,data=JSON.parse(html.slice(start,html.indexOf('</script>',start)));
  expect(data.ranges).toEqual([{start:0,count:36,kind:'main'},{start:36,count:36,kind:'background'},{start:72,count:36,kind:'highlight'}]);
  expect(data.radius).toBeCloseTo(Math.hypot(12,2,2)/2,12);
  const chunks=data.vertices.map((s:string)=>Uint8Array.from(atob(s),c=>c.charCodeAt(0)));
  const bytes=await new Response(new Blob(chunks).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(),view=new DataView(bytes);
  for(const [range,color]of [[1,[180/255,180/255,180/255,0.5]],[2,[1,0.32,0.32,0.5]]] as const){const offset=data.ranges[range].start*40;expect([24,28,32,36].map(i=>view.getFloat32(offset+i,true))).toEqual(color.map(Math.fround));}
});
