import type { GeometryBudget } from "./geometry-budget.js";
import type { Vec2 } from "./mesh.js";
import { fragments } from "./math.js";

export interface SvgPath { points: Vec2[]; closed: boolean }

export class SvgNumbers {
  position = 0;
  constructor(readonly source: string) {}
  skip(): void { while (this.position < this.source.length && " ,\t\n\r".includes(this.source[this.position]!)) this.position++; }
  hasNumber(): boolean { this.skip(); return this.position < this.source.length && "+-.0123456789".includes(this.source[this.position]!); }
  number(): number {
    this.skip(); const start = this.position;
    if (this.source[this.position] === "+" || this.source[this.position] === "-") this.position++;
    let digits = 0;
    const scan = (): void => { while (this.position < this.source.length && "0123456789".includes(this.source[this.position]!)) { this.position++; digits++; } };
    scan(); if (this.source[this.position] === ".") { this.position++; scan(); }
    if (!digits) throw new TypeError("Expected SVG number");
    if (this.source[this.position] === "e" || this.source[this.position] === "E") {
      this.position++; digits = 0;
      if (this.source[this.position] === "+" || this.source[this.position] === "-") this.position++;
      scan(); if (!digits) throw new TypeError("Invalid SVG exponent");
    }
    const value = Number(this.source.slice(start, this.position));
    if (!Number.isFinite(value)) throw new TypeError("SVG coordinates must be finite");
    return value;
  }
}

export function* svgPath(source: string, quality: readonly [number,number,number], budget: GeometryBudget): Generator<void, SvgPath[]> {
  const input = new SvgNumbers(source), paths: SvgPath[] = [];
  let point: Vec2 = [0,0], start: Vec2 = [0,0], control: Vec2 = [0,0], previous = "", command = "";
  let path: SvgPath | undefined;
  const add = (value: Vec2): void => {
    budget.allocate(1,0);
    if (!value.every(Number.isFinite)) throw new TypeError("SVG path coordinate overflow");
    if (!path) { path = {points:[point],closed:false}; paths.push(path); }
    path.points.push(value); point = value;
  };
  while (input.position < source.length) {
    if (budget.step()) yield;
    input.skip(); if (input.position === source.length) break;
    if (!input.hasNumber()) command = source[input.position++]!;
    if (!command || !"MmLlHhVvCcSsQqTtAaZz".includes(command)) throw new TypeError("Invalid SVG path command");
    const upper = command.toUpperCase(), relative = command !== upper;
    const pair = (): Vec2 => { const x = input.number(), y = input.number(); return relative ? [x + point[0],y + point[1]] : [x,y]; };
    if (upper === "Z") {
      if (path) path.closed = true;
      point = start; path = undefined; previous = upper; command = ""; continue;
    }
    if (upper === "M") {
      point = pair(); start = point; budget.allocate(1,0);
      path = {points:[point],closed:false}; paths.push(path); command = relative ? "l" : "L";
    } else if (upper === "L") add(pair());
    else if (upper === "H") add([input.number() + (relative ? point[0] : 0),point[1]]);
    else if (upper === "V") add([point[0],input.number() + (relative ? point[1] : 0)]);
    else if (upper === "C" || upper === "S" || upper === "Q" || upper === "T") {
      const origin = point;
      const cubic = upper === "C" || upper === "S", smooth = upper === "S" || upper === "T";
      const reflected: Vec2 = (cubic ? ["C","S"] : ["Q","T"]).includes(previous) ? [2*point[0]-control[0],2*point[1]-control[1]] : point;
      const first = smooth ? reflected : pair(), second = cubic ? pair() : first, end = pair();
      const steps=Math.max(20,Math.floor(quality[0]));
      budget.allocate(steps,0);
      for (let i = 1; i <= steps; i++) {
        if (budget.step()) yield;
        const t = i/steps, u = 1-t;
        add(cubic ? [u*u*u*origin[0]+3*u*u*t*first[0]+3*u*t*t*second[0]+t*t*t*end[0],u*u*u*origin[1]+3*u*u*t*first[1]+3*u*t*t*second[1]+t*t*t*end[1]]
          : [u*u*origin[0]+2*u*t*first[0]+t*t*end[0],u*u*origin[1]+2*u*t*first[1]+t*t*end[1]]);
      }
      control = second;
    } else if (upper === "A") {
      let rx = Math.abs(input.number()), ry = Math.abs(input.number());
      const rotation = input.number()*Math.PI/180;
      const flag = (): number => { input.skip(); const value=source[input.position++]; if (value !== "0" && value !== "1") throw new TypeError("Invalid SVG arc flag"); return Number(value); };
      const large = flag(), sweep = flag(), end = pair(), origin = point;
      if (rx === 0 || ry === 0) add(end);
      else if (origin[0] !== end[0] || origin[1] !== end[1]) {
        const cos = Math.cos(rotation), sin = Math.sin(rotation), dx=(origin[0]-end[0])/2, dy=(origin[1]-end[1])/2;
        const x=cos*dx+sin*dy, y=-sin*dx+cos*dy, radiusScale=Math.hypot(x/rx,y/ry);
        if (radiusScale>1) {rx*=radiusScale;ry*=radiusScale;}
        const factor=(large===sweep?-1:1)*Math.sqrt(Math.max(0,(rx*rx*ry*ry-rx*rx*y*y-ry*ry*x*x)/(rx*rx*y*y+ry*ry*x*x)));
        const cx=factor*rx*y/ry, cy=-factor*ry*x/rx;
        const center: Vec2=[cos*cx-sin*cy+(origin[0]+end[0])/2,sin*cx+cos*cy+(origin[1]+end[1])/2];
        const begin=Math.atan2((y-cy)/ry,(x-cx)/rx);
        let angle=Math.atan2((-y-cy)/ry,(-x-cx)/rx)-begin;
        if (sweep && angle<0) angle+=2*Math.PI;
        if (!sweep && angle>0) angle-=2*Math.PI;
        const steps=Math.max(1,Math.ceil(Math.abs(angle)*Math.max(28,fragments(Math.max(rx,ry),...quality))/(2*Math.PI)));
        budget.allocate(steps,0);
        for(let i=1;i<=steps;i++) {
          if(budget.step())yield;
          const a=begin+angle*i/steps, x=rx*Math.cos(a), y=ry*Math.sin(a);
          add(i===steps?end:[center[0]+cos*x-sin*y,center[1]+sin*x+cos*y]);
        }
      }
    }
    previous = upper;
  }
  return paths;
}
