import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

test.each(["fdp", "twopi"])("%s keeps nested sibling clusters and titles clear", async layout => {
  const source = `digraph { overlap=false; rankdir=TB; nodesep=.3; ranksep=.5;
    node[shape=box,style=filled];
    n0[label=A0]; n1[label=B0]; n2[label=C0]; n3[label=D0];
    compound=true;
    subgraph cluster_outer {label="Outer 0";style=rounded;
      subgraph cluster_left {label=Left;n0;n1;n0->n1;}
      subgraph cluster_right {label=Right;n2;n3;n2->n3;}
      n1->n2[ltail=cluster_left,lhead=cluster_right,label=handoff];
    }
    n0->n1;n1->n2;n2->n3;
  }`;
  const graph = JSON.parse(new TextDecoder().decode(await renderGraph(source,"json",layout,{},settings({}))));
  const clusters = graph.objects.filter((n: {bb?: string}) => n.bb);
  const nodes = graph.objects.filter((n: {pos?: string}) => n.pos);
  for (const cluster of clusters) {
    const [left,bottom,right,top] = cluster.bb.split(',').map(Number);
    for (const node of nodes) {
      const [x,y] = node.pos.split(',').map(Number);
      const width = Number(node.width)*72, height=Number(node.height)*72;
      if (cluster.nodes.includes(node._gvid)) {
        expect(y+height/2).toBeLessThan(top-16.8);
      } else {
        expect(x+width/2<=left || x-width/2>=right || y+height/2<=bottom || y-height/2>=top).toBe(true);
      }
    }
  }
  const a=clusters.find((n: {name:string})=>n.name==='cluster_left').bb.split(',').map(Number);
  const b=clusters.find((n: {name:string})=>n.name==='cluster_right').bb.split(',').map(Number);
  expect(a[2]<=b[0] || b[2]<=a[0] || a[3]<=b[1] || b[3]<=a[1]).toBe(true);
});
