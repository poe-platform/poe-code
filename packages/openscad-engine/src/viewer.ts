import type { axisPixels } from "./axes.js";
import type { SurfaceOrderNode } from "./csg.js";

/** Embedded verbatim in exported HTML. Keep this function self-contained. */
export async function mountViewer(guides: typeof axisPixels): Promise<void> {
  const canvas = document.querySelector<HTMLCanvasElement>("canvas")!;
  const status = document.querySelector<HTMLElement>("#status")!;
  const data = JSON.parse(document.querySelector("#model")!.textContent!) as {
    thrownTogether: boolean; axes: boolean; scales: boolean; axesColor: number[]; origin: number[]; vertices: string[]; lineVertices: number; edgeVertices: number; ranges: { start: number; count: number; kind: string; tree?: SurfaceOrderNode[] }[]; radius: number; bounds: { min: number[]; max: number[] }; flat: boolean; lighting: boolean; background: [number, number, number, number]; backgroundBottom: [number, number, number, number];
    view: { target: number[]; right: number[]; up: number[]; eye: number[]; distance: number; height?: number; fieldOfView: number; perspective: boolean; custom: boolean };
  };
  const gl = canvas.getContext("webgl", { antialias: true, alpha: true, stencil: true, premultipliedAlpha: true, preserveDrawingBuffer: true });
  if (!gl) { status.textContent = "This browser could not start the 3D viewer. Enable WebGL and reopen this file."; return; }
  const controls = new AbortController(), { signal } = controls;
  let frame = 0;
  const observer = new ResizeObserver(() => { if (!signal.aborted) schedule(); });
  canvas.addEventListener("webglcontextlost", event => {
    event.preventDefault();
    controls.abort(); cancelAnimationFrame(frame); observer.disconnect();
    delete canvas.dataset.rendered;
    status.textContent = "Graphics context lost. Waiting for recovery…";
    canvas.addEventListener("webglcontextrestored", () => {
      void mountViewer(guides).catch(() => { status.textContent = "Could not open this model."; });
    }, { once: true });
  }, { once: true });
  const shader = (type: number, source: string): WebGLShader => {
    const shader = gl.createShader(type)!; gl.shaderSource(shader, source); gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "Could not compile viewer shader");
    return shader;
  };
  let guideProgram: WebGLProgram | undefined;
  const guideBuffer = data.axes ? gl.createBuffer() : null;
  if (data.axes) {
    guideProgram = gl.createProgram()!;
    gl.attachShader(guideProgram, shader(gl.VERTEX_SHADER, "attribute vec3 position; attribute vec4 color; varying vec4 tint; void main(){gl_Position=vec4(position,1.0);gl_PointSize=1.0;tint=color;}"));
    gl.attachShader(guideProgram, shader(gl.FRAGMENT_SHADER, "precision mediump float; varying vec4 tint; void main(){vec4 c=clamp(tint,0.0,1.0);gl_FragColor=vec4(c.rgb*c.a,c.a);}"));
    gl.linkProgram(guideProgram);
    if (!gl.getProgramParameter(guideProgram, gl.LINK_STATUS)) throw new Error("Could not link axis shader");
  }
  const program = gl.createProgram()!;
  gl.attachShader(program, shader(gl.VERTEX_SHADER, `
    attribute vec3 position; attribute vec3 normal; attribute vec4 color; attribute vec2 offset;
    uniform vec3 right; uniform vec3 up; uniform vec3 eye; uniform vec3 target;
    uniform float distance; uniform float span; uniform float aspect; uniform float perspective; uniform float lighting;
    uniform float near; uniform float far; uniform float focal; uniform mediump float contours; uniform float edgeBias; uniform vec2 viewport;
    varying vec4 tint;
    vec4 project(vec3 point){
      vec3 relative=point-target;
      float x=dot(relative,right), y=dot(relative,up), z=distance-dot(relative,eye);
      if(perspective>0.5) return vec4(x*focal/aspect,y*focal,((far+near)*z-2.0*far*near)/(far-near),z);
      else return vec4(x/(span*aspect),y/span,(2.0*z-far-near)/(far-near),1.0);
    }
    void main(){
      gl_Position=project(position);
      if(contours>0.5){
        vec4 end=project(normal);
        if(perspective>0.5){
        if(gl_Position.w<near && end.w<near){gl_Position=vec4(0.0,0.0,-2.0,1.0);tint=color;return;}
        if(gl_Position.w<near)gl_Position=mix(gl_Position,end,(near-gl_Position.w)/(end.w-gl_Position.w));
        if(end.w<near)end=mix(end,gl_Position,(near-end.w)/(gl_Position.w-end.w));
        }
        vec2 delta=(end.xy/end.w-gl_Position.xy/gl_Position.w)*viewport;
        vec2 perpendicular=length(delta)>0.0?normalize(vec2(-delta.y,delta.x)):vec2(0.0);
        gl_Position=mix(gl_Position,end,offset.x);
        gl_Position.xy+=perpendicular*offset.y*2.0/viewport*gl_Position.w;
        gl_Position.z-=edgeBias*(perspective>0.5?4.0*far*near/(focal*viewport.y*(far-near)):4.0*span/(viewport.y*(far-near)));
        tint=color;return;
      }
      float shade=lighting<0.5?1.0:0.2+abs(dot(normal,normalize(-right+up+eye)));
      tint=vec4(color.rgb*shade,color.a);
    }`));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, "precision mediump float; varying vec4 tint; uniform float thrownTogether; uniform mediump float contours; void main(){vec4 c=clamp(tint,0.0,1.0);if(thrownTogether>0.5 && contours<0.5 && !gl_FrontFacing)c=vec4(1.0,0.0,1.0,1.0);gl_FragColor=vec4(c.rgb*c.a,c.a);}"));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "Could not link viewer shader");
  gl.useProgram(program);
  const compressed = data.vertices.map(chunk => Uint8Array.from(atob(chunk), character => character.charCodeAt(0)));
  const unpacked = await new Response(new Blob(compressed).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  if (signal.aborted) return;
  const bytes = new Uint8Array(unpacked), view = new DataView(unpacked);
  const vertices = new Float32Array(bytes.length / 4);
  for (let i = 0; i < vertices.length; i++) vertices[i] = view.getFloat32(i * 4, true);
  const modelBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, modelBuffer); gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
  const lineBuffer = gl.createBuffer(), lines = new Float32Array(data.lineVertices / 2 * 6 * 12);
  let lineOffset = 0;
  for (let start = vertices.length - data.lineVertices * 10; start < vertices.length; start += 20) {
    for (const [t, side] of [[0,-1],[1,-1],[1,1],[0,-1],[1,1],[0,1]]) {
      lines.set(vertices.subarray(start, start + 3), lineOffset);
      lines.set(vertices.subarray(start + 10, start + 13), lineOffset + 3);
      lines.set(vertices.subarray(start + 6, start + 10), lineOffset + 6);
      lines[lineOffset + 10] = t!; lines[lineOffset + 11] = side!; lineOffset += 12;
    }
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, lineBuffer); gl.bufferData(gl.ARRAY_BUFFER, lines, gl.STATIC_DRAW);
  const uniform = (name: string): WebGLUniformLocation | null => gl.getUniformLocation(program, name);
  gl.uniform1f(uniform("lighting"), data.lighting ? 1 : 0);
  gl.uniform3fv(uniform("target"), data.view.target);
  gl.uniform1f(uniform("focal"), 1 / Math.tan(data.view.fieldOfView * Math.PI / 360));
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  const backgroundProgram = gl.createProgram()!;
  gl.attachShader(backgroundProgram, shader(gl.VERTEX_SHADER, "attribute vec2 position; void main(){gl_Position=vec4(position,0.0,1.0);}"));
  gl.attachShader(backgroundProgram, shader(gl.FRAGMENT_SHADER, `precision mediump float;
    uniform vec4 topColor; uniform vec4 bottomColor; uniform float height;
    void main(){vec4 c=mix(bottomColor,topColor,gl_FragCoord.y/height);gl_FragColor=vec4(c.rgb*c.a,c.a);}`));
  gl.linkProgram(backgroundProgram);
  if (!gl.getProgramParameter(backgroundProgram, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(backgroundProgram) ?? "Could not link background shader");
  const backgroundPosition = gl.getAttribLocation(backgroundProgram, "position"), backgroundBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, backgroundBuffer); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,3,-1,-1,3]), gl.STATIC_DRAW);
  const projection = document.querySelector<HTMLButtonElement>("#projection")!;
  const rotatable = !data.flat || data.view.custom;
  let azimuth = 0, elevation = 0, zoom = 1, perspective = data.view.perspective;
  const draw = (): void => {
    frame = 0;
    const ratio = Math.min(window.devicePixelRatio || 1, 2), bounds = canvas.getBoundingClientRect();
    const width = Math.max(1, Math.round(bounds.width * ratio)), height = Math.max(1, Math.round(bounds.height * ratio));
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    gl.viewport(0, 0, width, height); gl.stencilMask(255); gl.clear(gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    gl.disable(gl.STENCIL_TEST); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.useProgram(backgroundProgram);
    for (const name of ["position", "normal", "color", "offset"]) gl.disableVertexAttribArray(gl.getAttribLocation(program, name));
    gl.bindBuffer(gl.ARRAY_BUFFER, backgroundBuffer); gl.enableVertexAttribArray(backgroundPosition); gl.vertexAttribPointer(backgroundPosition, 2, gl.FLOAT, false, 0, 0);
    gl.uniform4fv(gl.getUniformLocation(backgroundProgram, "topColor"), data.background);
    gl.uniform4fv(gl.getUniformLocation(backgroundProgram, "bottomColor"), data.backgroundBottom);
    gl.uniform1f(gl.getUniformLocation(backgroundProgram, "height"), height); gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disableVertexAttribArray(backgroundPosition); gl.useProgram(program); gl.enable(gl.DEPTH_TEST); gl.enable(gl.BLEND);
    gl.enable(gl.STENCIL_TEST); gl.stencilFunc(gl.ALWAYS, 1, 255); gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
    gl.bindBuffer(gl.ARRAY_BUFFER, modelBuffer);
    for (const [name, size, offset] of [["position", 3, 0], ["normal", 3, 12], ["color", 4, 24]] as const) {
      const attribute = gl.getAttribLocation(program, name); gl.enableVertexAttribArray(attribute); gl.vertexAttribPointer(attribute, size, gl.FLOAT, false, 40, offset);
    }
    const ca = Math.cos(azimuth), sa = Math.sin(azimuth), ce = Math.cos(elevation), se = Math.sin(elevation);
    const { right, up, eye } = data.view;
    const viewRight = right.map((value, i) => value * ca - eye[i]! * sa);
    const viewUp = up.map((value, i) => value * ce - (eye[i]! * ca + right[i]! * sa) * se);
    gl.uniform3fv(uniform("right"), viewRight);
    gl.uniform3fv(uniform("up"), viewUp);
    const viewEye = eye.map((value, i) => (value * ca + right[i]! * sa) * ce + up[i]! * se);
    gl.uniform3fv(uniform("eye"), viewEye);
    const fit = Math.max(1, height / width);
    const distance = data.view.distance * zoom * (data.view.custom ? 1 : fit);
    gl.uniform1f(uniform("distance"), distance);
    const near = Math.max(distance * 0.001, Number.MIN_VALUE);
    gl.uniform1f(uniform("near"), near);
    // Bound depth along the current view, so offscreen geometry does not erase nearby depth precision.
    const back = viewEye.reduce((sum, value, axis) => sum - value * (value >= 0 ? data.bounds.min[axis]! : data.bounds.max[axis]!), 0);
    const far = Math.max(distance * 2, distance + back), span = (data.view.height === undefined ? data.radius * 1.125 * fit : data.view.height / 2) * zoom;
    gl.uniform1f(uniform("far"), far);
    gl.uniform1f(uniform("span"), span);
    gl.uniform1f(uniform("aspect"), width / height); gl.uniform1f(uniform("perspective"), perspective ? 1 : 0);
    projection.textContent = perspective ? "Perspective" : "Orthographic";
    projection.setAttribute("aria-pressed", String(perspective));
    gl.uniform1f(uniform("lighting"), data.lighting ? 1 : 0); gl.uniform1f(uniform("contours"), 0);
    for (const range of data.ranges) {
      gl.uniform1f(uniform("thrownTogether"), data.thrownTogether && (range.kind === "main" || range.kind === "translucent") ? 1 : 0);
      if (range.kind === "main") gl.drawArrays(gl.TRIANGLES, range.start, range.count);
      else if (range.tree) {
        const pending: { index: number; draw?: boolean }[] = range.tree.length ? [{ index: 0 }] : [];
        while (pending.length) {
          const { index, draw } = pending.pop()!, node = range.tree[index]!;
          if (draw) { if (node.count) gl.drawArrays(gl.TRIANGLES, node.start, node.count); continue; }
          const side = node.normal.reduce((sum, value, axis) => sum + value * (perspective ? data.view.target[axis]! + viewEye[axis]! * distance : viewEye[axis]!), 0) - (perspective ? node.distance : 0);
          const near = side >= 0 ? node.front : node.back, far = side >= 0 ? node.back : node.front;
          if (near !== undefined) pending.push({ index: near });
          pending.push({ index, draw: true });
          if (far !== undefined) pending.push({ index: far });
        }
      }
      else {
        gl.enable(gl.CULL_FACE); gl.cullFace(gl.FRONT); gl.drawArrays(gl.TRIANGLES, range.start, range.count);
        gl.cullFace(gl.BACK); gl.drawArrays(gl.TRIANGLES, range.start, range.count); gl.disable(gl.CULL_FACE);
      }
    }
    if (data.lineVertices) {
      gl.uniform1f(uniform("contours"), 1); gl.uniform2f(uniform("viewport"), width, height);
      gl.bindBuffer(gl.ARRAY_BUFFER, lineBuffer);
      for (const [name, size, offset] of [["position",3,0],["normal",3,12],["color",4,24],["offset",2,40]] as const) {
        const attribute = gl.getAttribLocation(program, name); gl.enableVertexAttribArray(attribute); gl.vertexAttribPointer(attribute, size, gl.FLOAT, false, 48, offset);
      }
      gl.uniform1f(uniform("edgeBias"), 1);
      gl.stencilFunc(gl.EQUAL, 1, 255); gl.stencilMask(0);
      gl.drawArrays(gl.TRIANGLES, 0, data.edgeVertices * 3);
      gl.disable(gl.STENCIL_TEST); gl.disable(gl.DEPTH_TEST); gl.uniform1f(uniform("edgeBias"), 0);
      gl.drawArrays(gl.TRIANGLES, data.edgeVertices * 3, (data.lineVertices - data.edgeVertices) * 3);
      gl.enable(gl.DEPTH_TEST);
    }
    if (guideProgram) {
      const points: number[] = [];
      for (const [x,y,z,r,g,b,a] of guides({scales:data.scales,color:data.axesColor,width,height,right:viewRight,up:viewUp,eye:viewEye,target:data.origin,distance,span,near,far,perspective,fieldOfView:data.view.fieldOfView})) {
        const depth = z === 0 ? -1 : perspective ? ((far+near)-2*far*near/z)/(far-near) : (2*z-far-near)/(far-near);
        points.push((x+0.5)*2/width-1,1-(y+0.5)*2/height,depth,r,g,b,a);
      }
      gl.disable(gl.STENCIL_TEST); gl.useProgram(guideProgram);
      for (let index=0; index<gl.getParameter(gl.MAX_VERTEX_ATTRIBS); index++) gl.disableVertexAttribArray(index);
      gl.bindBuffer(gl.ARRAY_BUFFER,guideBuffer); gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(points),gl.DYNAMIC_DRAW);
      for (const [name,size,offset] of [["position",3,0],["color",4,12]] as const) {
        const attribute = gl.getAttribLocation(guideProgram,name); gl.enableVertexAttribArray(attribute); gl.vertexAttribPointer(attribute,size,gl.FLOAT,false,28,offset);
      }
      gl.drawArrays(gl.POINTS,0,points.length/7);
    }
    canvas.dataset.rendered = "true";
  };
  const schedule = (): void => { if (!frame) frame = requestAnimationFrame(draw); };
  const reset = (): void => { azimuth = 0; elevation = 0; zoom = 1; perspective = data.view.perspective; schedule(); };
  const changeZoom = (factor: number): void => { zoom = Math.max(0.05, Math.min(20, zoom * factor)); schedule(); };
  const orbit = (x: number, y: number): void => { if (!rotatable) return; azimuth += x; elevation = Math.max(-1.55, Math.min(1.55, elevation + y)); schedule(); };
  const pointers = new Map<number, { x: number; y: number }>();
  canvas.addEventListener("pointerdown", event => { canvas.setPointerCapture(event.pointerId); pointers.set(event.pointerId, { x: event.clientX, y: event.clientY }); }, { signal });
  canvas.addEventListener("pointermove", event => {
    const previous = pointers.get(event.pointerId); if (!previous) return;
    const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1];
    if (other) {
      const before = Math.hypot(previous.x - other.x, previous.y - other.y), after = Math.hypot(event.clientX - other.x, event.clientY - other.y);
      if (after > 0) changeZoom(before / after);
    } else orbit((previous.x - event.clientX) * 0.008, (event.clientY - previous.y) * 0.008);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  }, { signal });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) canvas.addEventListener(type, event => { pointers.delete((event as PointerEvent).pointerId); }, { signal });
  canvas.addEventListener("wheel", event => { event.preventDefault(); changeZoom(Math.exp(event.deltaY * 0.001)); }, { passive: false, signal });
  canvas.addEventListener("keydown", event => {
    if (event.key === "ArrowLeft") orbit(-0.1, 0);
    else if (event.key === "ArrowRight") orbit(0.1, 0);
    else if (event.key === "ArrowUp") orbit(0, 0.1);
    else if (event.key === "ArrowDown") orbit(0, -0.1);
    else if (event.key === "+" || event.key === "=") changeZoom(0.9);
    else if (event.key === "-") changeZoom(1.1);
    else if (event.key.toLowerCase() === "r") reset();
    else return;
    event.preventDefault();
  }, { signal });
  document.querySelector("#reset")!.addEventListener("click", reset, { signal });
  document.querySelector("#zoom-in")!.addEventListener("click", () => changeZoom(0.8), { signal });
  document.querySelector("#zoom-out")!.addEventListener("click", () => changeZoom(1.25), { signal });
  projection.addEventListener("click", () => { perspective = !perspective; schedule(); }, { signal });
  document.querySelector("#save-image")!.addEventListener("click", () => {
    draw(); const link = document.createElement("a"); link.download = "model.png"; link.href = canvas.toDataURL("image/png"); link.click();
  }, { signal });
  observer.observe(canvas);
  status.textContent = rotatable ? "Drag to orbit · Scroll to zoom · Arrow keys to rotate" : "Scroll to zoom · R to reset";
  draw();
}
