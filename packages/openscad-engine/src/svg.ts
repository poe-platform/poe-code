import type { GeometryAsset } from "./assets.js";
import type { GeometryBudget } from "./geometry-budget.js";
import type { Region, Vec2 } from "./mesh.js";
import { booleanRegion, unionRegions } from "./regions.js";
import { SvgNumbers, svgPath, type SvgPath } from "./svg-path.js";
import { strokeSvg } from "./svg-stroke.js";
import { fragments } from "./math.js";
import { parseXml, type XmlElement } from "./xml.js";
import type { ScadValue } from "./values.js";

type Transform = [number,number,number,number,number,number];
function multiply(a: Transform, b: Transform): Transform {
  return [a[0]*b[0]+a[2]*b[1],a[1]*b[0]+a[3]*b[1],a[0]*b[2]+a[2]*b[3],a[1]*b[2]+a[3]*b[3],a[0]*b[4]+a[2]*b[5]+a[4],a[1]*b[4]+a[3]*b[5]+a[5]];
}

function transform(source = ""): Transform {
  let result: Transform = [1,0,0,1,0,0];
  const input = new SvgNumbers(source);
  while (input.position < source.length) {
    input.skip(); if (input.position === source.length) break;
    const start = input.position;
    while (input.position < source.length && source[input.position] !== "(" && !" \t\r\n".includes(source[input.position]!)) input.position++;
    const name = source.slice(start,input.position); input.skip();
    if(source[input.position++] !== "(") throw new TypeError("Invalid SVG transform");
    const values: number[] = [];
    while(input.hasNumber()) { if(values.length===6)throw new TypeError("Too many SVG transform values"); values.push(input.number()); }
    if(source[input.position++] !== ")") throw new TypeError("Unterminated SVG transform");
    const [x=0,y=0] = values; let matrix: Transform;
    if(name === "matrix" && values.length===6) matrix=values as Transform;
    else if(name === "translate" && values.length>=1 && values.length<=2) matrix=[1,0,0,1,x,y];
    else if(name === "scale" && values.length>=1 && values.length<=2) matrix=[x,0,0,values[1]??x,0,0];
    else if(name === "rotate" && (values.length===1 || values.length===3)) {
      const angle=x*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle),cy=values[2]??0;
      matrix=[cos,sin,-sin,cos,y-cos*y+sin*cy,cy-sin*y-cos*cy];
    } else if((name === "skewX" || name === "skewY") && values.length===1) matrix=name === "skewX"?[1,0,Math.tan(x*Math.PI/180),1,0,0]:[1,Math.tan(x*Math.PI/180),0,1,0,0];
    else throw new TypeError(`Invalid SVG transform: ${name}`);
    result=multiply(result,matrix);
  }
  return result;
}

function length(source: string | undefined, dpi: number, fallback = 0): number {
  if(source===undefined || !source.trim()) return fallback;
  const input=new SvgNumbers(source), value=input.number(), unit=source.slice(input.position).trim();
  if(unit==="%")return value*fallback/100;
  const scales: Record<string,number>={mm:1,cm:10,in:25.4,pt:25.4/72,pc:25.4/6,px:25.4/dpi,"":25.4/dpi};
  if(!Object.hasOwn(scales,unit)) throw new TypeError(`Unsupported SVG length unit: ${unit}`);
  return value*scales[unit]!;
}

function numeric(source: string | undefined, fallback = 0): number {
  return source === undefined ? fallback : new SvgNumbers(source).number();
}

export function* importSvg(asset: GeometryAsset, parameters: Readonly<Record<string,ScadValue>>, budget: GeometryBudget): Generator<void,Region> {
  const root=yield* parseXml(new TextDecoder().decode(asset.bytes),budget);
  if(root.name.split(":").at(-1)!=="svg") throw new TypeError("Expected SVG document");
  const dpi=typeof parameters.dpi === "number" && parameters.dpi>0 ? parameters.dpi : 72;
  const quality: [number,number,number]=[typeof parameters.$fn==="number"?parameters.$fn:0,typeof parameters.$fa==="number"?parameters.$fa:12,typeof parameters.$fs==="number"?parameters.$fs:2];
  if(!quality.every(Number.isFinite) || !Number.isFinite(dpi))throw new TypeError("SVG tessellation settings must be finite");
  let width=length(root.attributes.width,dpi),height=length(root.attributes.height,dpi);
  let page: Transform=[1,0,0,-1,0,height];
  if(root.attributes.viewBox) {
    const numbers=new SvgNumbers(root.attributes.viewBox),box: number[]=[];
    while(numbers.hasNumber()) {if(box.length===4)throw new TypeError("Invalid SVG viewBox");box.push(numbers.number());}
    if(box.length!==4 || box[2]!<=0 || box[3]!<=0)throw new TypeError("Invalid SVG viewBox");
    width=length(root.attributes.width,dpi,box[2]!*25.4/dpi);
    height=length(root.attributes.height,dpi,box[3]!*25.4/dpi);
    const sx=width?width/box[2]!:1,sy=height?height/box[3]!:1;
    page=[sx,0,0,-sy,-box[0]!*sx,height-box[1]!*sy];
  }
  const ids=new Map<string,XmlElement>(),pending=[root];
  while(pending.length) {
    const node=pending.pop()!;
    if(budget.step())yield;
    if(node.attributes.id)ids.set(node.attributes.id,node);
    for(const child of node.children)pending.push(child);
  }
  const regions: Region[]=[],active=new Set<XmlElement>();
  const selectedId=typeof parameters.id === "string" ? parameters.id : undefined,layer=typeof parameters.layer === "string" ? parameters.layer : undefined;
  function* visit(node: XmlElement, parent: Transform, inherited: Record<string,string>, idSelected: boolean, layerSelected: boolean, referenced=false): Generator<void> {
    if(budget.step())yield;
    if(active.has(node))throw new TypeError("Recursive SVG use reference");
    if(active.size>=512)throw new RangeError("SVG reference depth limit exceeded");
    active.add(node);
    try {
      const name=node.name.split(":").at(-1)!,a=node.attributes;
      if(["metadata","title","desc","style","script","clipPath","mask"].includes(name) || (!referenced && ["defs","symbol"].includes(name)))return;
      const style={...inherited};
      for(const key of ["fill","fill-rule","stroke","stroke-width","stroke-linecap","stroke-linejoin","stroke-miterlimit","display","visibility"])if(a[key]!==undefined)style[key]=a[key];
      for(const declaration of (a.style??"").split(";")) {const colon=declaration.indexOf(":");if(colon>=0)style[declaration.slice(0,colon).trim()]=declaration.slice(colon+1).trim();}
      if(style.display==="none")return;
      const matrix=multiply(parent,transform(a.transform));
      idSelected ||= selectedId!==undefined && a.id===selectedId;
      layerSelected ||= layer!==undefined && name==="g" && a["inkscape:groupmode"]==="layer" && a["inkscape:label"]===layer;
      if(name==="use") {
        const href=a.href??a["xlink:href"]??"";
        if(href && !href.startsWith("#"))throw new TypeError("SVG external use references are not supported");
        const reference=ids.get(href.slice(1));
        if(reference)yield* visit(reference,multiply(matrix,[1,0,0,1,numeric(a.x),numeric(a.y)]),style,idSelected,layerSelected,true);
        return;
      }
      let paths: SvgPath[]=[];
      if(idSelected && layerSelected && style.visibility!=="hidden" && style.visibility!=="collapse") {
        if(name==="path") paths=yield* svgPath(a.d??"",quality,budget);
        else if(name==="polygon" || name==="polyline") {
          const input=new SvgNumbers(a.points??""),points: Vec2[]=[];
          while(input.hasNumber()){if(budget.step())yield;budget.allocate(1,0);points.push([input.number(),input.number()]);}
          paths=[{points,closed:name==="polygon"}];
        } else if(name==="line")paths=[{points:[[numeric(a.x1),numeric(a.y1)],[numeric(a.x2),numeric(a.y2)]],closed:false}];
        else if(name==="rect") {
          const x=numeric(a.x),y=numeric(a.y),w=numeric(a.width),h=numeric(a.height);
          const rx=Math.min(w/2,Math.max(0,numeric(a.rx,numeric(a.ry)))),ry=Math.min(h/2,Math.max(0,numeric(a.ry,rx)));
          if(w>0 && h>0) {
            const points: Vec2[]=[];
            const steps=Math.max(10,Math.ceil(fragments(Math.max(rx,ry),...quality)/4));
            budget.allocate(steps*4,0);
            if(rx && ry)for(let quadrant=0;quadrant<4;quadrant++)for(let i=0;i<steps;i++){
              if(budget.step())yield;
              const angle=(quadrant+i/(steps-1))*Math.PI/2;
              points.push([x+(quadrant===0 || quadrant===3?w-rx:rx)+rx*Math.cos(angle),y+(quadrant<2?h-ry:ry)+ry*Math.sin(angle)]);
            }
            else points.push([x,y],[x+w,y],[x+w,y+h],[x,y+h]);
            budget.allocate(points.length,0);paths=[{points,closed:true}];
          }
        } else if(name==="circle" || name==="ellipse") {
          const cx=numeric(a.cx),cy=numeric(a.cy),rx=numeric(name==="circle"?a.r:a.rx),ry=name==="circle"?rx:numeric(a.ry),points: Vec2[]=[];
          const steps=Math.max(40,fragments(Math.max(rx,ry),...quality));
          budget.allocate(steps,0);
          if(rx>0 && ry>0)for(let i=0;i<steps;i++) {if(budget.step())yield;const angle=i*Math.PI*2/steps;points.push([cx+rx*Math.cos(angle),cy+ry*Math.sin(angle)]);}
          paths=[{points,closed:true}];
        }
        // OpenSCAD imports outlines: closed paths fill with even-odd winding,
        // while open paths become strokes, independently of SVG paint colors.
        const open=paths.filter(path=>!path.closed);
        if(open.length) {
          const stroke=yield* strokeSvg(open,numeric(style["stroke-width"],1),style["stroke-linecap"]??"butt",style["stroke-linejoin"]??"miter",numeric(style["stroke-miterlimit"],4),budget);
          for(const contour of stroke.contours)for(const point of contour){if(budget.step())yield;const [x,y]=point;point[0]=matrix[0]*x+matrix[2]*y+matrix[4];point[1]=matrix[1]*x+matrix[3]*y+matrix[5];}
          // Reflections reverse both outer and hole winding consistently.
          if(matrix[0]*matrix[3]-matrix[1]*matrix[2]<0)for(const contour of stroke.contours)contour.reverse();
          regions.push(stroke);
        }
        {
          const contours: Vec2[][]=[];
          for(const path of paths)if(path.closed && path.points.length>=3) {
            const points: Vec2[]=[];
            for(const [x,y] of path.points) {if(budget.step())yield;points.push([matrix[0]*x+matrix[2]*y+matrix[4],matrix[1]*x+matrix[3]*y+matrix[5]]);}
            contours.push(points);
          }
          if(contours.length)regions.push(yield* booleanRegion("union",{dimension:2,contours},{dimension:2,contours:[]},budget));
        }
      }
      for(const child of node.children)yield* visit(child,matrix,style,idSelected,layerSelected);
    } finally {active.delete(node);}
  }
  yield* visit(root,page,{},selectedId===undefined,layer===undefined);
  const result=yield* unionRegions(regions,budget);
  if(parameters.center===true && result.contours.length) {
    const min: Vec2=[Infinity,Infinity],max: Vec2=[-Infinity,-Infinity];
    for(const contour of result.contours)for(const point of contour)for(const axis of [0,1] as const){min[axis]=Math.min(min[axis],point[axis]);max[axis]=Math.max(max[axis],point[axis]);}
    for(const contour of result.contours)for(const point of contour){if(budget.step())yield;point[0]-=(min[0]+max[0])/2;point[1]-=(min[1]+max[1])/2;}
  }
  return result;
}
