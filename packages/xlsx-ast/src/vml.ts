/** Excel's legacy textboxes contain HTML br tags in otherwise XML VML parts.
 * Normalize only those tokens; the XML parser still validates the whole part.
 * Keep lexical state across ZIP chunks, including quoted attributes and literals. */
export async function* normalizeVml(source: AsyncIterable<string>): AsyncGenerator<string> {
  let token = "", quote = "", textbox = 0;
  for await (const chunk of source) {
    let start = 0;
    for (let index = 0; index < chunk.length; index++) {
      const character = chunk[index]!;
      if (!token) {
        if (character !== "<") continue;
        if (index > start) yield chunk.slice(start, index);
        token = "<";
        continue;
      }
      token += character;
      if (token.startsWith("<!--")) { if (!token.endsWith("-->")) continue; }
      else if (token.startsWith("<![CDATA[")) { if (!token.endsWith("]]>")) continue; }
      else if (token.startsWith("<?")) { if (!token.endsWith("?>")) continue; }
      else {
        if (quote) { if (character === quote) quote = ""; continue; }
        if (character === '"' || character === "'") { quote = character; continue; }
        if (character !== ">") continue;
      }
      const closing = token[1] === "/";
      const offset = closing ? 2 : 1;
      let end = offset;
      while (end < token.length && !" \t\r\n/>".includes(token[end]!)) end++;
      const name = token[1] === "!" || token[1] === "?" ? "" : token.slice(offset, end);
      if (name.slice(name.indexOf(":") + 1) === "textbox") {
        if (closing) textbox = Math.max(0, textbox - 1);
        else if (!token.endsWith("/>")) textbox++;
      } else if (textbox && name === "br") {
        if (closing && token.slice(end, -1).trim() === "") token = "";
        else if (!closing && !token.endsWith("/>")) token = token.slice(0, -1) + "/>";
      }
      yield token;
      token = "";
      start = index + 1;
    }
    if (!token && start < chunk.length) yield chunk.slice(start);
  }
  // Let the strict XML parser diagnose truncated markup.
  if (token) yield token;
}
