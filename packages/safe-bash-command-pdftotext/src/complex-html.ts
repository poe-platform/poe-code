import { escapeXml } from "./text-markup.js";

export function* htmlNavigation(stem: string, firstPage: number, lastPage: number, index: boolean, complex: boolean, hasOutline = false): Generator<string> {
  const basename = escapeXml(stem.slice(stem.lastIndexOf("/") + 1));
  yield '<!DOCTYPE html>\n<html>\n<head><meta charset="utf-8"/><title></title></head>\n';
  if (index) {
    yield "<body>\n";
    for (let page = firstPage; page <= lastPage; page++) {
      yield `<a href="${complex ? `${basename}-${page}.html` : `${basename}s.html#${page}`}" target="contents">Page ${page}</a><br/>\n`;
    }
    if (hasOutline) yield `<a href="${complex ? `${basename}-outline.html` : `${basename}s.html#outline`}" target="contents">Outline</a><br/>\n`;
    yield "</body>\n";
  } else {
    yield `<frameset cols="100,*">\n<frame name="links" src="${basename}_ind.html"/>\n<frame name="contents" src="${complex ? `${basename}-${firstPage}.html` : `${basename}s.html`}"/>\n</frameset>\n`;
  }
  yield "</html>\n";
}
