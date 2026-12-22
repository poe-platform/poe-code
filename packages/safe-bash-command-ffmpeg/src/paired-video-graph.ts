export function parsePairedVideoGraph(graph: string, maps: string[]) {
  let expression = graph.trim();
  const labels: string[] = [];
  while (expression.startsWith("[")) {
    const end = expression.indexOf("]");
    if (end < 0) return undefined;
    labels.push(expression.slice(1, end));
    expression = expression.slice(end + 1).trim();
  }
  const name = expression.split("=", 1)[0]!.split("[", 1)[0]!.split(",", 1)[0]!.split("@", 1)[0]!.trim();
  if (name !== "bm3d" && name !== "colormap" && name !== "lut2" && name !== "mix" && name !== "multiply" && name !== "corr" && name !== "msad" && name !== "identity" && name !== "maskedclamp" && name !== "maskedthreshold" && name !== "limitdiff" && name !== "ssim" && name !== "psnr" && name !== "ssim360" && name !== "varblur" && name !== "blend" && name !== "midequalizer" && name !== "guided" && name !== "morpho" && name !== "paletteuse" && name !== "haldclut") return undefined;
  if ((name === "guided" || name === "bm3d") && labels.length < 2) return undefined;
  if (expression.endsWith("]")) {
    const start = expression.lastIndexOf("[");
    const output = expression.slice(start);
    if (start < 0 || output === "[]" || maps.length !== 1 || maps[0] !== output) {
      throw new Error(`${name}: output label must be mapped exactly once`);
    }
    expression = expression.slice(0, start).trim();
  } else if (maps.length) throw new Error(`${name}: unsupported output map`);
  if (!labels.length) {
    labels.push("0:v", "1:v");
    if (name === "maskedclamp" || name === "colormap") labels.push("2:v");
  }
  if (name === "maskedclamp" || name === "colormap" ? labels.length !== 3 : labels.length !== 2 && !(name === "limitdiff" && labels.length === 3)) {
    throw new Error(`${name}: expected ${name === "maskedclamp" || name === "colormap" ? "three" : name === "limitdiff" ? "two or three" : "two"} video inputs`);
  }
  const inputs = labels.map(label => {
    const [input, selector, ordinal = "0", ...extra] = label.split(":");
    if (selector !== "v" || extra.length || ![input, ordinal].every(value =>
      value && [...value].every(char => char >= "0" && char <= "9") && Number.isSafeInteger(Number(value)))) {
      throw new Error(`${name}: invalid video input label ${label}`);
    }
    return { input: Number(input), ordinal: Number(ordinal) };
  });
  if (expression.includes(";") || expression.includes("[") || expression.includes("]")) {
    throw new Error(`${name}: unsupported filter graph`);
  }
  return { name, inputs, expression };
}
