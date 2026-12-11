import {odtLength} from "./odt-length.js";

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

export function odtImagePlacement(width: string | undefined, height: string | undefined, anchor: string | undefined, x: string | undefined, y: string | undefined) {
  const size = {width: odtLength(width), height: odtLength(height)};
  if (size.width <= 0 || size.height <= 0) throw new Error("Invalid ODT image dimensions");
  if (anchor !== undefined && anchor !== "as-char" && anchor !== "page") throw new Error("Unsupported ODT image anchor");
  return {...size, pagePosition: anchor === "page" ? {x: odtLength(x ?? "0pt"), y: odtLength(y ?? "0pt")} : undefined};
}

export type OdtImageMargins = {left?: number; top?: number; right?: number; bottom?: number};

export function odtGraphicMargins(attributes: ReadonlyMap<string, string>): OdtImageMargins {
  const margins: OdtImageMargins = {};
  for (const side of ["left", "top", "right", "bottom"] as const) {
    const value = attributes.get(`margin-${side}`) ?? attributes.get("margin");
    if (value !== undefined) margins[side] = odtLength(value);
  }
  return margins;
}
