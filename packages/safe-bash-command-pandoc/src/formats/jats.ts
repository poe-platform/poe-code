import type {FormatDescriptor} from "../formats.js";
import {jatsReader, jatsWriter} from "../jats.js";
export default {
  name: "jats", reader: jatsReader, writer: jatsWriter,
  aliases: {write: ["jats_archiving", "jats_articleauthoring", "jats_publishing"]},
  read: true, write: true, media: "text", inputEncoding: "utf8",
  suffixes: ["jats"], extensions: {},
  options: {read: [], write: ["standalone", "rawContent"]}
} satisfies FormatDescriptor;
