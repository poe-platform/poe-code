export function playlistType(file: string): "m3u" | "pls" | undefined {
  if (file.startsWith("|")) return;
  const name = file.split("?")[0]!.toLowerCase();
  if (name.endsWith(".m3u")) return "m3u";
  if (name.endsWith(".pls")) return "pls";
}

export function* playlistFiles(text: string, file: string, type: "m3u" | "pls"): Generator<string> {
  const directory = file.slice(0, file.lastIndexOf("/") + 1);
  for (let start = 0; start < text.length;) {
    let end = start;
    while (end < text.length && text[end] !== "\r" && text[end] !== "\n") end++;
    let first = start;
    start = end + 1;
    // SoX formats.c skips C-locale whitespace only at the start of a line.
    while (first < end && " \t\v\f".includes(text[first]!)) first++;
    const raw = text.slice(first, end);
    const comment = raw.indexOf(type === "pls" ? ";" : "#");
    let last = comment < 0 ? raw.length : comment;
    // Trailing vertical tabs and Unicode whitespace are filename characters.
    while (last > 0 && " \t\f".includes(raw[last - 1]!)) last--;
    let name = raw.slice(0, last);
    if (type === "pls") {
      const equals = name.indexOf("=");
      const number = name.slice(4, equals);
      if (equals < 5 || name.slice(0, 4).toLowerCase() !== "file" ||
          [...number].some((digit) => digit < "0" || digit > "9")) continue;
      name = name.slice(equals + 1);
    }
    if (name) yield name.startsWith("/") || name.includes("://") ? name : directory + name;
  }
}
