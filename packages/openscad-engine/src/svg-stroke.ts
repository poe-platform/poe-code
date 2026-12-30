import type { GeometryBudget } from "./geometry-budget.js";
import type { Region, Vec2 } from "./mesh.js";
import { regionArea, unionRegions } from "./regions.js";
import type { SvgPath } from "./svg-path.js";

export function* strokeSvg(paths: SvgPath[], width: number, cap: string, join: string, miterLimit: number, budget: GeometryBudget): Generator<void, Region> {
  const regions: Region[] = [], radius=width/2;
  if(!(radius>0) || !Number.isFinite(radius))return {dimension:2,contours:[]};
  const add=(points: Vec2[]):void=>{
    budget.allocate(points.length,0);
    if(regionArea(points)<0)points.reverse();
    regions.push({dimension:2,contours:[points]});
  };
  function* round(center: Vec2, start: number, angle: number): Generator<void> {
    const increment=2*Math.acos(1-0.002);
    const count=Math.ceil(Math.abs(angle)/increment);
    if(!Number.isSafeInteger(count))throw new RangeError("SVG stroke subdivision limit exceeded");
    budget.allocate(count+3,0);
    const points: Vec2[]=[center];
    for(let i=0;i<=count;i++) {
      if(budget.step())yield;
      const a=start+(i===count?angle:Math.sign(angle)*i*increment);
      points.push([center[0]+radius*Math.cos(a),center[1]+radius*Math.sin(a)]);
    }
    if(regionArea(points)<0)points.reverse();
    regions.push({dimension:2,contours:[points]});
  }
  for(const path of paths) {
    const points: Vec2[]=[];
    for(const point of path.points)if(!points.length || point[0]!==points.at(-1)![0] || point[1]!==points.at(-1)![1])points.push(point);
    if(path.closed && points.length>1 && points[0]![0]===points.at(-1)![0] && points[0]![1]===points.at(-1)![1])points.pop();
    if(points.length<2)continue;
    const count=path.closed?points.length:points.length-1, directions: Vec2[]=[], normals: Vec2[]=[];
    for(let i=0;i<count;i++) {
      if(budget.step())yield;
      const a=points[i]!,b=points[(i+1)%points.length]!,length=Math.hypot(b[0]-a[0],b[1]-a[1]);
      const d: Vec2=[(b[0]-a[0])/length,(b[1]-a[1])/length],n: Vec2=[-d[1]*radius,d[0]*radius];
      directions.push(d);normals.push(n);
      const before=!path.closed && cap==="square" && i===0?radius:0,after=!path.closed && cap==="square" && i===count-1?radius:0;
      add([[a[0]-d[0]*before+n[0],a[1]-d[1]*before+n[1]],[b[0]+d[0]*after+n[0],b[1]+d[1]*after+n[1]],
        [b[0]+d[0]*after-n[0],b[1]+d[1]*after-n[1]],[a[0]-d[0]*before-n[0],a[1]-d[1]*before-n[1]]]);
    }
    for(let i=path.closed?0:1;i<count;i++) {
      if(budget.step())yield;
      const previous=(i+count-1)%count,a=directions[previous]!,b=directions[i]!,cross=a[0]*b[1]-a[1]*b[0],vertex=points[i]!;
      if(Math.abs(cross)<1e-12)continue;
      const side=cross>0?-1:1,n=normals[previous]!,m=normals[i]!;
      const first: Vec2=[vertex[0]+side*n[0],vertex[1]+side*n[1]],last: Vec2=[vertex[0]+side*m[0],vertex[1]+side*m[1]];
      if(join==="round") {yield* round(vertex,Math.atan2(side*n[1],side*n[0]),Math.atan2(cross,a[0]*b[0]+a[1]*b[1]));continue;}
      const wedge: Vec2[]=[vertex,first];
      let square=true;
      if(join!=="bevel") {
        const t=((last[0]-first[0])*b[1]-(last[1]-first[1])*b[0])/cross,tip: Vec2=[first[0]+t*a[0],first[1]+t*a[1]];
        if(Math.hypot(tip[0]-vertex[0],tip[1]-vertex[1])<=radius*miterLimit){wedge.push(tip);square=false;}
      }
      if(square) {
        const x=side*(n[0]+m[0]),y=side*(n[1]+m[1]),length=Math.hypot(x,y),bisector: Vec2=[x/length,y/length];
        for(const [point,direction] of [[first,a],[last,b]] as const) {
          const t=(radius-bisector[0]*(point[0]-vertex[0])-bisector[1]*(point[1]-vertex[1]))/(bisector[0]*direction[0]+bisector[1]*direction[1]);
          wedge.push([point[0]+t*direction[0],point[1]+t*direction[1]]);
        }
      }
      wedge.push(last);add(wedge);
    }
    if(!path.closed && cap==="round") {
      const first=normals[0]!,last=normals.at(-1)!;
      yield* round(points[0]!,Math.atan2(first[1],first[0]),Math.PI);
      yield* round(points.at(-1)!,Math.atan2(-last[1],-last[0]),Math.PI);
    }
  }
  return yield* unionRegions(regions,budget);
}
