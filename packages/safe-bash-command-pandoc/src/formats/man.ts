import type {FormatDescriptor} from "../formats.js";
import {textReader, textWriter} from "../text-formats.js";
export default {
  name: "man", reader: textReader("man"), writer: textWriter("man"),
  read: true, write: true, media: "text", inputEncoding: "utf8",
  suffixes: ["man", "1", "2", "3", "4", "5", "6", "7", "8", "9"], extensions: {},
  options: {read: [], write: ["standalone", "rawContent"]}
} satisfies FormatDescriptor;
