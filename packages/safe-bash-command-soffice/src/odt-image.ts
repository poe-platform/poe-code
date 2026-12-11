/** ODF package references never grant access to host files or remote URLs. */
export function odtImagePath(href: string | undefined): string {
  if (!href || href.length > 4096) throw new Error("Invalid ODT image reference");
  let path: string;
  try { path = decodeURIComponent(href); } catch { throw new Error("Invalid ODT image reference"); }
  while (path.startsWith("./")) path = path.slice(2);
  if (!path || path.startsWith("/") || path.includes(":") || path.includes("\\") || path.includes("\0") || path.includes("?") || path.includes("#") || path.split("/").some(part => part === ".."))
    throw new Error("Invalid ODT image reference: expected a package resource");
  return path;
}

function length(value: string | undefined): number {
  if (!value || value.length > 64) throw new Error("Invalid ODT image length");
  const units: Record<string, number> = {in: 72, cm: 72 / 2.54, mm: 72 / 25.4, pt: 1, pc: 12, px: 0.75};
  const factor = units[value.slice(-2)], number = value.slice(0, -2);
  let digits = 0, dots = 0;
  for (const [index, character] of [...number].entries()) {
    if (character >= "0" && character <= "9") digits++;
    else if (character === ".") dots++;
    else if (index !== 0 || character !== "-" && character !== "+") throw new Error("Invalid ODT image length");
  }
  const points = Number(number) * (factor ?? NaN);
  if (!digits || dots > 1 || !Number.isFinite(points)) throw new Error("Invalid ODT image length");
  return points;
}

export function odtImagePlacement(width: string | undefined, height: string | undefined, anchor: string | undefined, x: string | undefined, y: string | undefined) {
  const size = {width: length(width), height: length(height)};
  if (size.width <= 0 || size.height <= 0) throw new Error("Invalid ODT image dimensions");
  if (anchor !== undefined && anchor !== "as-char" && anchor !== "page") throw new Error("Unsupported ODT image anchor");
  return {...size, pagePosition: anchor === "page" ? {x: length(x ?? "0pt"), y: length(y ?? "0pt")} : undefined};
}

export type OdtImageMargins = {left?: number; top?: number; right?: number; bottom?: number};

export function odtGraphicMargins(attributes: ReadonlyMap<string, string>): OdtImageMargins {
  const margins: OdtImageMargins = {};
  for (const side of ["left", "top", "right", "bottom"] as const) {
    const value = attributes.get(`margin-${side}`) ?? attributes.get("margin");
    if (value !== undefined) margins[side] = length(value);
  }
  return margins;
}
