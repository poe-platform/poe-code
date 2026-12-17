export function playlistType(file: string): "m3u" | "pls" | undefined {
  if (file.startsWith("|")) return;
  const name = file.split("?")[0]!.toLowerCase();
  if (name.endsWith(".m3u")) return "m3u";
  if (name.endsWith(".pls")) return "pls";
}

export function* playlistFiles(text: string, file: string, type: "m3u" | "pls"): Generator<string> {
  const directory = file.slice(0, file.lastIndexOf("/") + 1);
  for (const raw of text.replaceAll("\r", "\n").split("\n")) {
    let name = raw.split(type === "pls" ? ";" : "#")[0]!.trim();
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
