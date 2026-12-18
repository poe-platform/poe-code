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
    const raw = text.slice(start, end);
    start = end + 1;
    const comment = raw.indexOf(type === "pls" ? ";" : "#");
    let name = (comment < 0 ? raw : raw.slice(0, comment)).trim();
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
