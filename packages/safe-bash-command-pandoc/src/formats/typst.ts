import type {FormatDescriptor} from "../formats.js";
import {textReader, textWriter} from "../text-formats.js";
export default {
  name: "typst", reader: textReader("typst"), writer: textWriter("typst"),
  read: true, write: true, media: "text", inputEncoding: "utf8",
  suffixes: ["typ", "typst"], extensions: {},
  options: {read: [], write: ["standalone", "rawContent"]}
} satisfies FormatDescriptor;
