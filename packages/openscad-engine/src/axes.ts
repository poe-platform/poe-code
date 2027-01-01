export interface AxisView {
  width: number; height: number; right: number[]; up: number[]; eye: number[]; target: number[];
  color?: number[] | undefined; scales?: boolean | undefined; distance: number; span: number; near: number; far: number; perspective: boolean; fieldOfView: number;
}
export type AxisPixel = [x: number, y: number, depth: number, red: number, green: number, blue: number, alpha: number];

/** Self-contained so the offline viewer and software renderer share axis placement and stippling. */
export function* axisPixels(view: AxisView): Generator<AxisPixel> {
  const { width, height, right, up, eye, target, distance, span, near, far, perspective, fieldOfView } = view;
  const focal = height / (2 * Math.tan(fieldOfView * Math.PI / 360)), aspect = width / height;
  const x0 = -target.reduce((sum, value, axis) => sum + value * right[axis]!, 0);
  const y0 = -target.reduce((sum, value, axis) => sum + value * up[axis]!, 0);
  const z0 = distance + target.reduce((sum, value, axis) => sum + value * eye[axis]!, 0);
  function* line(a: number[], b: number[], dashed = false, color = view.color ?? [0,0,0,1]): Generator<AxisPixel> {
    const dx = b[0]! - a[0]!, dy = b[1]! - a[1]!, length = Math.hypot(dx, dy);
    if (!Number.isFinite(length) || length < 1e-9 || length > Math.hypot(width, height) + 32) return;
    const steps = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)));
    for (let step = 0; step <= steps; step++) {
      const t = step / steps, x = Math.floor(a[0]! + dx*t), y = Math.floor(a[1]! + dy*t);
      if (x < 0 || x >= width || y < 0 || y >= height || dashed && Math.floor(length * t) % 5 >= 2) continue;
      const z = a[2] === 0 ? 0 : perspective ? 1 / ((1-t)/a[2]! + t/b[2]!) : a[2]! * (1-t) + b[2]! * t;
      yield [x,y,z,color[0]!,color[1]!,color[2]!,color[3]!];
    }
  }
  for (let axis = 0; axis < 3; axis++) {
    const dx = right[axis]!, dy = up[axis]!, dz = -eye[axis]!;
    let lower = -Infinity, upper = Infinity;
    const clip = (offset: number, slope: number): void => {
      if (slope === 0) { if (offset < 0) upper = -Infinity; }
      else if (slope > 0) lower = Math.max(lower,-offset/slope);
      else upper = Math.min(upper,-offset/slope);
    };
    clip(z0-near,dz); clip(far-z0,-dz);
    const sx = perspective ? width/(2*focal) : span*aspect, sy = perspective ? height/(2*focal) : span;
    clip((perspective ? z0*sx : sx)+x0,(perspective ? dz*sx : 0)+dx);
    clip((perspective ? z0*sx : sx)-x0,(perspective ? dz*sx : 0)-dx);
    clip((perspective ? z0*sy : sy)+y0,(perspective ? dz*sy : 0)+dy);
    clip((perspective ? z0*sy : sy)-y0,(perspective ? dz*sy : 0)-dy);
    if (!(lower < upper) || !Number.isFinite(lower) || !Number.isFinite(upper)) continue;
    const project = (t: number): number[] => {
      const z = z0+dz*t, scale = perspective ? focal/z : height/(2*span);
      return [width/2+(x0+dx*t)*scale,height/2-(y0+dy*t)*scale,z];
    };
    if (lower < 0) yield* line(project(lower),project(Math.min(0,upper)),true);
    if (upper > 0) yield* line(project(Math.max(0,lower)),project(upper));
    if (view.scales) {
      const a = project(lower), b = project(upper), length = Math.hypot(b[0]!-a[0]!,b[1]!-a[1]!);
      if (length < 16) continue;
      const tx = (b[0]!-a[0]!)/length, ty = (b[1]!-a[1]!)/length;
      const scale = perspective ? distance : span/Math.tan(fieldOfView*Math.PI/360);
      let step = 10 ** (Math.floor(Math.log10(scale))-1);
      // Bound traversal even when perspective clips an almost end-on axis over a huge range.
      const maximum = Math.ceil(Math.hypot(width,height)/6);
      if ((upper-lower)/step > maximum) step = 10 ** Math.ceil(Math.log10((upper-lower)/maximum));
      if (!(step > 0) || !Number.isFinite(step)) continue;
      const major = scale/step < 30 ? 2 : 10, first = Math.ceil(lower/step), last = Math.floor(upper/step);
      if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) continue;
      const glyphs: Record<string, number[]> = {
        "0":[14,17,19,21,25,17,14], "1":[4,12,4,4,4,4,14], "2":[14,17,1,2,4,8,31],
        "3":[30,1,1,14,1,1,30], "4":[2,6,10,18,31,2,2], "5":[31,16,16,30,1,1,30],
        "6":[14,16,16,30,17,17,14], "7":[31,1,2,4,8,8,8], "8":[14,17,17,14,17,17,14],
        "9":[14,17,17,15,1,1,14], "-":[0,0,0,31,0,0,0], ".":[0,0,0,0,0,12,12],
        "e":[0,0,14,17,31,16,14], "+":[0,4,4,31,4,4,0]
      };
      let previous = -Infinity, labelEnd = -Infinity;
      for (let index = first; index <= last; index++) {
        if (index === 0) continue;
        const p = project(index*step), along = (p[0]!-a[0]!)*tx+(p[1]!-a[1]!)*ty;
        if (along-previous < 4) continue;
        previous = along;
        const labeled = index%major === 0, tick = labeled && major === 10 ? 16 : 8;
        yield* line(p,[p[0]!-ty*tick,p[1]!+tx*tick,p[2]!],index<0);
        if (!labeled) continue;
        const value = Number((index*step).toPrecision(String(Math.abs(index)).length));
        if (!Number.isFinite(value)) continue;
        const label = String(value);
        if (along-label.length*3 < labelEnd+6) continue;
        labelEnd = along+label.length*3;
        const sign = tx < -1e-9 || Math.abs(tx)<1e-9 && ty>0 ? -1 : 1, ux=tx*sign, uy=ty*sign;
        const color = view.color ?? [0,0,0,1];
        for (let character=0;character<label.length;character++) {
          const rows = glyphs[label[character]!]!;
          for (let row=0;row<7;row++) for (let column=0;column<5;column++) {
            if (!(rows[row]! & (1<<(4-column)))) continue;
            const u=character*6+column-label.length*3, v=row-10;
            const x=Math.floor(p[0]!+ux*u-uy*v), y=Math.floor(p[1]!+uy*u+ux*v);
            if (x>=0&&x<width&&y>=0&&y<height) yield [x,y,p[2]!,color[0]!,color[1]!,color[2]!,color[3]!];
          }
        }
      }
    }
  }
  // A fixed-size orientation indicator remains legible while the model is zoomed.
  const origin = [30,height-20,0], strokes = [
    [[0,0,5,7],[0,7,5,0]], [[0,0,2.5,3.5],[5,0,2.5,3.5],[2.5,3.5,2.5,7]], [[0,0,5,0],[5,0,0,7],[0,7,5,7]]
  ];
  for (let axis = 0; axis < 3; axis++) {
    const end = [origin[0]!+right[axis]!*16,origin[1]!-up[axis]!*16,0];
    yield* line(origin,end,false,[axis===0?1:0,axis===1?1:0,axis===2?1:0,1]);
    for (const stroke of strokes[axis]!) yield* line([end[0]!+stroke[0]!,end[1]!-7+stroke[1]!,0],[end[0]!+stroke[2]!,end[1]!-7+stroke[3]!,0]);
  }
}
