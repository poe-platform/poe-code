/** Embedded verbatim in exported HTML. Keep this function self-contained. */
export async function mountViewer(): Promise<void> {
  const canvas = document.querySelector<HTMLCanvasElement>("canvas")!;
  const status = document.querySelector<HTMLElement>("#status")!;
  const data = JSON.parse(document.querySelector("#model")!.textContent!) as {
    vertices: string[]; radius: number; flat: boolean; lighting: boolean; background: [number, number, number, number]; backgroundBottom: [number, number, number, number];
    view: { target: number[]; right: number[]; up: number[]; eye: number[]; distance: number; height?: number; fieldOfView: number; perspective: boolean; custom: boolean };
  };
  const gl = canvas.getContext("webgl", { antialias: true, alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: true });
  if (!gl) { status.textContent = "This browser could not start the 3D viewer. Enable WebGL and reopen this file."; return; }
  const shader = (type: number, source: string): WebGLShader => {
    const shader = gl.createShader(type)!; gl.shaderSource(shader, source); gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "Could not compile viewer shader");
    return shader;
  };
  const program = gl.createProgram()!;
  gl.attachShader(program, shader(gl.VERTEX_SHADER, `
    attribute vec3 position; attribute vec3 normal; attribute vec4 color;
    uniform vec3 right; uniform vec3 up; uniform vec3 eye; uniform vec3 target;
    uniform float distance; uniform float span; uniform float aspect; uniform float perspective; uniform float lighting;
    uniform float near; uniform float far; uniform float focal;
    varying vec4 tint;
    void main(){
      vec3 relative=position-target;
      float x=dot(relative,right), y=dot(relative,up), z=distance-dot(relative,eye);
      if(perspective>0.5) gl_Position=vec4(x*focal/aspect,y*focal,((far+near)*z-2.0*far*near)/(far-near),z);
      else gl_Position=vec4(x/(span*aspect),y/span,(2.0*z-far-near)/(far-near),1.0);
      float shade=lighting<0.5?1.0:0.2+abs(dot(normal,normalize(-right+up+eye)));
      tint=vec4(color.rgb*shade,color.a);
    }`));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, "precision mediump float; varying vec4 tint; void main(){vec4 c=clamp(tint,0.0,1.0);gl_FragColor=vec4(c.rgb*c.a,c.a);}"));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "Could not link viewer shader");
  gl.useProgram(program);
  const compressed = data.vertices.map(chunk => Uint8Array.from(atob(chunk), character => character.charCodeAt(0)));
  const unpacked = await new Response(new Blob(compressed).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  const bytes = new Uint8Array(unpacked), view = new DataView(unpacked);
  const vertices = new Float32Array(bytes.length / 4);
  for (let i = 0; i < vertices.length; i++) vertices[i] = view.getFloat32(i * 4, true);
  const modelBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, modelBuffer); gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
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
  let azimuth = 0, elevation = 0, zoom = 1, perspective = data.view.perspective, frame = 0;
  const draw = (): void => {
    frame = 0;
    const ratio = Math.min(window.devicePixelRatio || 1, 2), bounds = canvas.getBoundingClientRect();
    const width = Math.max(1, Math.round(bounds.width * ratio)), height = Math.max(1, Math.round(bounds.height * ratio));
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    gl.viewport(0, 0, width, height); gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.useProgram(backgroundProgram);
    for (const name of ["position", "normal", "color"]) gl.disableVertexAttribArray(gl.getAttribLocation(program, name));
    gl.bindBuffer(gl.ARRAY_BUFFER, backgroundBuffer); gl.enableVertexAttribArray(backgroundPosition); gl.vertexAttribPointer(backgroundPosition, 2, gl.FLOAT, false, 0, 0);
    gl.uniform4fv(gl.getUniformLocation(backgroundProgram, "topColor"), data.background);
    gl.uniform4fv(gl.getUniformLocation(backgroundProgram, "bottomColor"), data.backgroundBottom);
    gl.uniform1f(gl.getUniformLocation(backgroundProgram, "height"), height); gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disableVertexAttribArray(backgroundPosition); gl.useProgram(program); gl.enable(gl.DEPTH_TEST); gl.enable(gl.BLEND);
    gl.bindBuffer(gl.ARRAY_BUFFER, modelBuffer);
    for (const [name, size, offset] of [["position", 3, 0], ["normal", 3, 12], ["color", 4, 24]] as const) {
      const attribute = gl.getAttribLocation(program, name); gl.enableVertexAttribArray(attribute); gl.vertexAttribPointer(attribute, size, gl.FLOAT, false, 40, offset);
    }
    const ca = Math.cos(azimuth), sa = Math.sin(azimuth), ce = Math.cos(elevation), se = Math.sin(elevation);
    const { right, up, eye } = data.view;
    gl.uniform3fv(uniform("right"), right.map((value, i) => value * ca - eye[i]! * sa));
    gl.uniform3fv(uniform("up"), up.map((value, i) => value * ce - (eye[i]! * ca + right[i]! * sa) * se));
    gl.uniform3fv(uniform("eye"), eye.map((value, i) => (value * ca + right[i]! * sa) * ce + up[i]! * se));
    const fit = Math.max(1, height / width);
    const distance = data.view.distance * zoom * (data.view.custom ? 1 : fit);
    gl.uniform1f(uniform("distance"), distance);
    gl.uniform1f(uniform("near"), Math.max(distance * 0.001, data.radius * 1e-6));
    gl.uniform1f(uniform("far"), distance + data.radius * 2 + Math.hypot(...data.view.target));
    gl.uniform1f(uniform("span"), (data.view.height === undefined ? data.radius * 1.125 * fit : data.view.height / 2) * zoom);
    gl.uniform1f(uniform("aspect"), width / height); gl.uniform1f(uniform("perspective"), perspective ? 1 : 0);
    projection.textContent = perspective ? "Perspective" : "Orthographic";
    projection.setAttribute("aria-pressed", String(perspective));
    gl.drawArrays(gl.TRIANGLES, 0, vertices.length / 10);
    canvas.dataset.rendered = "true";
  };
  const schedule = (): void => { if (!frame) frame = requestAnimationFrame(draw); };
  const reset = (): void => { azimuth = 0; elevation = 0; zoom = 1; perspective = data.view.perspective; schedule(); };
  const changeZoom = (factor: number): void => { zoom = Math.max(0.05, Math.min(20, zoom * factor)); schedule(); };
  const orbit = (x: number, y: number): void => { if (!rotatable) return; azimuth += x; elevation = Math.max(-1.55, Math.min(1.55, elevation + y)); schedule(); };
  const pointers = new Map<number, { x: number; y: number }>();
  canvas.addEventListener("pointerdown", event => { canvas.setPointerCapture(event.pointerId); pointers.set(event.pointerId, { x: event.clientX, y: event.clientY }); });
  canvas.addEventListener("pointermove", event => {
    const previous = pointers.get(event.pointerId); if (!previous) return;
    const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1];
    if (other) {
      const before = Math.hypot(previous.x - other.x, previous.y - other.y), after = Math.hypot(event.clientX - other.x, event.clientY - other.y);
      if (after > 0) changeZoom(before / after);
    } else orbit((previous.x - event.clientX) * 0.008, (event.clientY - previous.y) * 0.008);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) canvas.addEventListener(type, event => { pointers.delete((event as PointerEvent).pointerId); });
  canvas.addEventListener("wheel", event => { event.preventDefault(); changeZoom(Math.exp(event.deltaY * 0.001)); }, { passive: false });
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
  });
  document.querySelector("#reset")!.addEventListener("click", reset);
  document.querySelector("#zoom-in")!.addEventListener("click", () => changeZoom(0.8));
  document.querySelector("#zoom-out")!.addEventListener("click", () => changeZoom(1.25));
  projection.addEventListener("click", () => { perspective = !perspective; schedule(); });
  document.querySelector("#save-image")!.addEventListener("click", () => {
    draw(); const link = document.createElement("a"); link.download = "model.png"; link.href = canvas.toDataURL("image/png"); link.click();
  });
  canvas.addEventListener("webglcontextlost", event => { event.preventDefault(); status.textContent = "Graphics context lost. Reopen the file to restore the view."; });
  new ResizeObserver(schedule).observe(canvas);
  status.textContent = rotatable ? "Drag to orbit · Scroll to zoom · Arrow keys to rotate" : "Scroll to zoom · R to reset";
  draw();
}
