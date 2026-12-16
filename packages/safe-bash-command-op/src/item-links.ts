import type { OpObject } from "./types.js";

export function parseItemLink(selector: string): URL | undefined {
  if (!URL.canParse(selector)) return undefined;
  const url = new URL(selector);
  if (url.protocol !== "https:" || !["start.1password.com", "start.1password.eu", "start.1password.ca"].includes(url.host) || url.pathname !== "/open/i" || url.username || url.password || url.hash || ["a", "v", "i"].some(key => url.searchParams.getAll(key).length !== 1 || !url.searchParams.get(key))) throw new Error("Invalid item sharing link");
  return url;
}

export function resolveItemLink(selector: string, objects: readonly OpObject[], account: string | undefined): string {
  const link = parseItemLink(selector);
  if (!link) return selector;
  const id = link.searchParams.get("i")!;
  const vault = link.searchParams.get("v")!;
  if (link.searchParams.get("a") !== account || !objects.some(object => object.id === id && (typeof object.vault === "string" ? object.vault : (object.vault as OpObject | undefined)?.id) === vault)) throw new Error("Item sharing link is outside the selected account or vault");
  return id;
}
