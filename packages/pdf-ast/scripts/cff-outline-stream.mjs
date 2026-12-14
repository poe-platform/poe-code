/** Keep the vendored interpreter and its synchronous convenience API on the
 * same operators while allowing retained rendering to drain each operator. */
export function streamCffOutlines(source) {
  const start = source.indexOf("function compileCharString("),
    end = source.indexOf("\nvar Commands = class", start) >= 0
      ? source.indexOf("\nvar Commands = class", start)
      : source.indexOf("\nclass Commands", start);
  if (start < 0 || end < start) throw new Error("CFF outline source markers changed");
  // Immediate reads stay in this frame; only a real Promise suspends it.
  // Delegating a generator for every operand inflates cold JIT compilation.
  const resolved = expression => `(value = ${expression}, value instanceof Promise ? yield value : value)`;
  let parser = source.slice(start, end);
  for (const expression of ["view.getInt16(i)", "v - 139", "(v - 247) * 256 + code[i++] + 108", "-(v - 251) * 256 - code[i++] - 108", "view.getInt32(i) / 65536"]) {
    parser = parser.replaceAll(`stack.push(${expression});`, `${resolved(`pushOperand(${expression})`)};`);
  }
  parser = parser.replace("function compileCharString(", "function* compileCharString(")
    .replace("  function parse(code) {", "  function* parse(code, depth = 0) {\n    let value;\n    if (cmds.streaming && depth > cmds.maxSubrDepth) { cmds.onFrameAllocation?.(256); cmds.maxSubrDepth = depth; }")
    .replaceAll("parse(subrCode);", "yield* parse(subrCode, depth + 1);")
    .replaceAll("            compileCharString(", "            yield* compileCharString(")
    .replace("  parse(charStringCode);", "  yield* parse(charStringCode);")
    .replaceAll("stack.pop()", resolved("stack.pop()"))
    .replaceAll("stack.shift()", resolved("stack.shift()"))
    .replace("  const stack = [];", `  const stack = cmds.createStack?.(cmds.depth) ?? [];
  function pushOperand(value) {
    if (!Array.isArray(stack)) return stack.push(value);
    if (cmds.streaming && stack.length + 1 > cmds.maxOperands) { cmds.onFrameAllocation?.(16); cmds.maxOperands = stack.length + 1; }
    stack.push(value);
  }
`);
  // Subroutines and seac share this budget, even when they emit no drawing
  // commands. Only caller-backed execution is asynchronous.
  parser = parser.replace("    while (i < code.length) {", `    while (i < code.length) {
      if (cmds.createStack && ++cmds.work % 4096 === 0) {
        yield new Promise(resolve => setTimeout(resolve, 0));
      }`);
  parser = parser.replace("const view = new DataView(code.buffer, code.byteOffset, code.byteLength);", "const view = ArrayBuffer.isView(code) ? new DataView(code.buffer, code.byteOffset, code.byteLength) : null;")
    .replaceAll("code[i++]", `(ArrayBuffer.isView(code) ? code[i++] : ${resolved("code.byte(i++)")})`)
    .replaceAll("view.getInt16(i)", "(view ? view.getInt16(i) : (yield code.int(i, 2)))")
    .replaceAll("view.getInt32(i)", "(view ? view.getInt32(i) : (yield code.int(i, 4)))");
  parser = parser.replaceAll("font.fdSelect.getFDIndex(glyphId)", resolved("font.fdSelect.getFDIndex(glyphId)"))
    .replaceAll("font.fdArray[fdIndex]", resolved("cffIndexValue(font.fdArray, fdIndex)"))
    .replaceAll("font.subrs[n + font.subrsBias]", resolved("cffIndexValue(font.subrs, n + font.subrsBias)"))
    .replaceAll("font.gsubrs[n]", resolved("cffIndexValue(font.gsubrs, n)"))
    .replaceAll("font.glyphs[cmap.glyphId]", resolved("cffIndexValue(font.glyphs, cmap.glyphId)"))
    .replaceAll("subrCode = subrs[n];", `subrCode = ${resolved("cffIndexValue(subrs, n)")};`);
  parser = parser.split("\n").map(line => {
    if (!["moveTo", "lineTo", "bezierCurveTo"].some(name => line.trimStart().startsWith(name + "("))) return line;
    // Keep contour starts observable immediately. Batch subsequent drawing
    // commands within the existing scratch admission (at most 70 numbers).
    const ready = line.trimStart().startsWith("moveTo(") ? "cmds.streaming" : "cmds.streaming && cmds.cmds.length >= 64";
    return line + "\n" + line.slice(0, line.indexOf(line.trimStart())) + `if (${ready}) { yield cmds.getPath(); cmds.cmds.length = 0; }`;
  }).join("\n");
  // Separate seac invocations have their own operand stack, but share commands.
  const body = parser.indexOf("{\n") + 2, close = parser.lastIndexOf("}");
  parser = parser.slice(0, body) + "  cmds.depth = (cmds.depth ?? 0) + 1;\n  if (cmds.streaming && cmds.depth > cmds.maxDepth) { cmds.onFrameAllocation?.(4096); cmds.maxDepth = cmds.depth; }\n  try {\n" + parser.slice(body, close) + "  } finally { cmds.depth--; }\n" + parser.slice(close);
  source = source.slice(0, start) + `function cffIndexValue(index, key) { return Array.isArray(index) ? index[key] : index?.get(key); }
` + parser + source.slice(end);
  const marker = "    compileCharString(code, cmds, this, glyphId);";
  if (!source.includes(marker)) throw new Error("CFF compiler source marker changed");
  source = source.replace(marker, "    for (const ignored of compileCharString(code, cmds, this, glyphId)) { /* synchronous collector */ }");
  const method = `  *glyphCommands(code, glyphId, onAllocation, createStack) {
    onAllocation?.(16384);
    if (!code?.length) return;
    let value;
    if ((ArrayBuffer.isView(code) ? code[0] : ${resolved("code.byte(0)")}) === 14) return;
    let matrix = this.fontMatrix;
    if (this.isCFFCIDFont) {
      const index = ${resolved("this.fdSelect.getFDIndex(glyphId)")};
      if (index >= 0 && index < this.fdArray.length) matrix = ${resolved("cffIndexValue(this.fdArray, index)")}.getByName("FontMatrix") || FONT_IDENTITY_MATRIX;
    }
    assert(isNumberArray(matrix, 6), "Expected a valid fontMatrix.");
    const cmds = new Commands();
    cmds.streaming = true;
    cmds.createStack = createStack;
    cmds.work = 0;
    cmds.maxDepth = 1;
    cmds.maxSubrDepth = 10;
    cmds.maxOperands = 48;
    cmds.onFrameAllocation = onAllocation;
    cmds.transform(matrix.slice());
    yield* compileCharString(code, cmds, this, glyphId);
    if (cmds.hasPoints) {
      cmds.add(DrawOPS.closePath);
      yield cmds.getPath();
    }
  }
`;
  const at = source.indexOf("  compileGlyphImpl(code, cmds, glyphId) {", source.indexOf("class Type2Compiled") >= 0 ? source.indexOf("class Type2Compiled") : source.indexOf("var Type2Compiled"));
  if (at < 0) throw new Error("CFF Type2 source marker changed");
  return source.slice(0, at) + method + source.slice(at);
}
