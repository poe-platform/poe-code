/** Parse the option layer after the filtergraph layer has been unescaped. */
export function parseMovie(argument: string) {
  const options: string[] = [];
  let option = "";
  let quoted = false;
  for (let i = 0; i < argument.length; i++) {
    const char = argument[i]!;
    if (char === "'") quoted = !quoted;
    else if (!quoted && char === "\\" && i + 1 < argument.length) option += argument[++i]!;
    else if (!quoted && char === ":") { options.push(option); option = ""; }
    else option += char;
  }
  if (quoted) throw new Error("movie: unterminated option quote");
  options.push(option);
  let path = "";
  let format: string | undefined;
  let selector = "v:0";
  let videoSize: string | undefined;
  let pixelFormat: string | undefined;
  let framerate: string | undefined;
  let loop = 1;
  let seekPoint = 0;
  for (const [index, option] of options.entries()) {
    const equals = option.indexOf("=");
    const key = equals < 0 ? ["filename", "format_name", "stream_index", "seek_point"][index] : option.slice(0, equals);
    const value = equals < 0 ? option : option.slice(equals + 1);
    if (key === "loop") {
      loop = Number(value);
      if (!value.trim() || !Number.isInteger(loop) || loop < 1 || loop > 2147483647) {
        throw new Error("movie: loop requires a finite positive integer");
      }
    } else if (key === "filename") path = value;
    else if (key === "format_name" || key === "f") format = value || undefined;
    else if (key === "format_opts") {
      // The movie option parser has already removed the dictionary's escapes.
      for (const entry of value.split(":")) {
        const separator = entry.indexOf("=");
        const name = entry.slice(0, separator);
        const setting = entry.slice(separator + 1);
        if (separator < 1 || !setting) throw new Error("movie: invalid format_opts dictionary");
        if (name === "video_size") videoSize = setting;
        else if (name === "pixel_format") pixelFormat = setting;
        else if (name === "framerate") framerate = setting;
        else throw new Error(`movie: unsupported format option ${name}`);
      }
    }
    else if (key === "seek_point" || key === "sp") {
      seekPoint = Number(value);
      if (!value.trim() || !Number.isFinite(seekPoint) || seekPoint < 0 || seekPoint > Number.MAX_SAFE_INTEGER / 1_000_000) {
        throw new Error("movie: invalid seek_point");
      }
    } else if (key === "stream_index" || key === "si" || key === "dec_threads") {
      const number = Number(value);
      if (!value.trim() || !Number.isInteger(number) || number < (key === "dec_threads" ? 0 : -1) || number > 2147483647) {
        throw new Error(`movie: invalid ${key}`);
      }
      if (key !== "dec_threads") selector = number === -1 ? "v:0" : String(number);
    } else if (key === "streams" || key === "s") {
      const parts = value.split(":");
      const ordinal = parts[0] === "v" ? parts[1] ?? "0" : parts[0]!;
      if (parts.length > (parts[0] === "v" ? 2 : 1) || !ordinal.length ||
          !Array.from(ordinal).every(char => char >= "0" && char <= "9") || !Number.isSafeInteger(Number(ordinal))) {
        throw new Error("movie: expected one video stream specifier");
      }
      selector = parts[0] === "v" ? `v:${ordinal}` : ordinal;
    } else throw new Error(`movie: unsupported option ${key}`);
  }
  // Movie reads only the command's virtual filesystem, never protocols or stdin.
  if (!path || path.includes(":") || path === "-") throw new Error("movie: expected a local virtual filename");
  return { path, format, selector, videoSize, pixelFormat, framerate, loop, seekPoint };
}
