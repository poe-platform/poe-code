/** Writer recognizes these reciprocal anchors as editable footnotes on import. */
export function htmlFootnoteAnchor(number: number, symbol = false): string {
  const name = `sdfootnote${number}`, source = symbol ? "sym" : "anc", target = symbol ? "anc" : "sym";
  return `<a class="sdfootnote${source}" name="${name}${source}" href="#${name}${target}">${symbol ? number : `<sup>${number}</sup>`}</a>`;
}
