/** Manual pixel contours retain their authored vertices in Word's 21600-unit canvas. */
export function odtPictureContour(attributes: Map<string, string>, imageWidth: number, imageHeight: number, widthTwips: number): {x: number; y: number}[] | undefined {
  const width = attributes.get("svg:width")?.trim(), height = attributes.get("svg:height")?.trim();
  if (attributes.get("draw:recreate-on-edit")?.trim() === "true" || !width?.endsWith("px") || !height?.endsWith("px")) return;
  const pixelWidth = Number(width.slice(0, -2)), pixelHeight = Number(height.slice(0, -2));
  const numbers = (value: string) => value.replaceAll(",", " ").replaceAll("\t", " ").replaceAll("\n", " ").replaceAll("\r", " ").split(" ").filter(Boolean).map(Number);
  const box = numbers(attributes.get("svg:viewBox") ?? "");
  if (![pixelWidth, pixelHeight, imageWidth, imageHeight, widthTwips].every(value => Number.isFinite(value) && value > 0) || box.length !== 4 || !box.every(Number.isFinite) || box[2]! <= 0 || box[3]! <= 0) throw new Error("Invalid ODT picture contour bounds");
  const points: {x: number; y: number}[] = [];
  const polygon = attributes.get("draw:points"), path = attributes.get("svg:d");
  if ((polygon ?? path ?? "").length > 4096) throw new Error("ODT picture contour limit exceeded");
  if (polygon !== undefined) {
    const coordinates = numbers(polygon);
    if (coordinates.length % 2 || !coordinates.every(Number.isFinite)) throw new Error("Invalid ODT picture contour points");
    for (let i = 0; i < coordinates.length; i += 2) points.push({x: coordinates[i]!, y: coordinates[i + 1]!});
  } else if (path !== undefined) {
    let at = 0, command = "", x = 0, y = 0;
    const skip = () => { while (at < path.length && (path[at] === "," || !path[at]!.trim())) at++; };
    const number = () => {
      skip();
      const start = at;
      if (path[at] === "+" || path[at] === "-") at++;
      let digits = 0;
      while (at < path.length && "0123456789".includes(path[at]!)) { at++; digits++; }
      if (path[at] === ".") {
        at++;
        while (at < path.length && "0123456789".includes(path[at]!)) { at++; digits++; }
      }
      if (!digits) throw new Error("Invalid ODT picture contour coordinate");
      if (path[at] === "e" || path[at] === "E") {
        at++;
        if (path[at] === "+" || path[at] === "-") at++;
        const exponent = at;
        while (at < path.length && "0123456789".includes(path[at]!)) at++;
        if (at === exponent) throw new Error("Invalid ODT picture contour coordinate");
      }
      const value = Number(path.slice(start, at));
      if (!Number.isFinite(value)) throw new Error("Invalid ODT picture contour coordinate");
      return value;
    };
    while (at < path.length) {
      skip();
      if (at === path.length) break;
      if ("MmLlHhVvZz".includes(path[at]!)) command = path[at++]!;
      else if (!command || !"0123456789.+-".includes(path[at]!)) throw new Error("Unsupported ODT picture contour path");
      const kind = command.toUpperCase(), relative = kind !== command;
      if (!points.length && kind !== "M" || points.length && kind === "M") throw new Error("Unsupported ODT picture contour subpath");
      if (kind === "Z") { skip(); if (at !== path.length) throw new Error("Unsupported ODT picture contour subpath"); break; }
      if (kind !== "V") x = number() + (relative ? x : 0);
      if (kind !== "H") y = number() + (relative ? y : 0);
      points.push({x, y});
      if (points.length > 512) throw new Error("ODT picture contour limit exceeded");
      if (kind === "M") command = relative ? "l" : "L";
    }
  }
  if (points.length < 3 || points.length > 512) throw new Error("Invalid ODT picture contour point count");
  if (points.at(-1)!.x !== points[0]!.x || points.at(-1)!.y !== points[0]!.y) points.push({...points[0]!});
  const round = (value: number) => Math.trunc(value + (value < 0 ? -0.5 : 0.5));
  // Writer first rounds viewBox vertices to image pixels, then to Word units.
  // Its export correction stretches right, shrinks bottom and shifts left by
  // 15 twips relative to the image's natural width, not its displayed frame.
  const move = Math.trunc(21600 * 15 / widthTwips);
  for (const point of points) {
    point.x = round(round(round((point.x - box[0]!) * pixelWidth / box[2]!) * 21600 / imageWidth) * (21600 + move) / 21600) - move;
    point.y = round(round(round((point.y - box[1]!) * pixelHeight / box[3]!) * 21600 / imageHeight) * (21600 - move) / 21600);
    if (![point.x, point.y].every(value => Number.isSafeInteger(value) && value >= -2147483648 && value <= 2147483647)) throw new Error("Invalid DOCX picture contour coordinate");
  }
  return points;
}
