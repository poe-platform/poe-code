import type {XmlElement} from "@poe-code/safe-fs/xml";

/** Keep deleted text only for editable DOC export; final-text renderers omit it. */
export function docxWord97Deletions(paragraph: XmlElement) {
  const deleted = new Map<XmlElement, {author: string; date: number}>();
  const pending = [paragraph];
  while (pending.length) {
    const element = pending.pop()!;
    if (element.localName !== "del" || !element.children.length) {
      pending.push(...element.children);
      continue;
    }
    const attribute = (name: string) => element.attributes.find(item => item.localName === name)?.value;
    const author = attribute("author") ?? "", date = new Date(attribute("date") ?? "");
    if (author.length > 0xfffe) throw new Error("DOC deletion author exceeds the Word97 string limit");
    if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() < 1900 || date.getUTCFullYear() > 2411)
      throw new Error("Invalid Word97 deletion date");
    const revision = {author, date: (date.getUTCMinutes() | date.getUTCHours() << 6 | date.getUTCDate() << 11 | (date.getUTCMonth() + 1) << 16 | (date.getUTCFullYear() - 1900) << 20 | date.getUTCDay() << 29) >>> 0};
    for (const run of element.children) {
      if (run.localName !== "r") throw new Error("DOC tracked deletions support text runs only");
      for (const part of run.children) {
        if (part.localName === "rPr") continue;
        if (part.localName !== "delText") throw new Error("DOC tracked deletions support deleted text only");
        deleted.set(part, revision);
      }
    }
  }
  return deleted;
}
