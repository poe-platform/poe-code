import { probeOggStreamSource, readOgg, type AudioAst } from "@poe-code/audio-ast";

/** SoX prints annotation records, not the editor's normalized tag dictionary. */
export async function audioAnnotations(audio: AudioAst, signal: AbortSignal): Promise<string[]> {
  if (audio.format === "aiff") {
    const comments: string[] = [];
    for (const node of audio.nodes) {
      if (node.type !== "COMT" && node.type !== "ANNO") continue;
      const decoder = new TextDecoder();
      let text = "";
      if (node.type === "COMT") {
        // parseAudio already checked record bounds and padding. SoX concatenates
        // their text bytes before splitting annotations at literal newlines.
        const view = new DataView(node.data.buffer, node.data.byteOffset, node.data.byteLength);
        let offset = 2;
        for (let index = 0; index < view.getUint16(0); index++) {
          const length = view.getUint16(offset + 6);
          text += decoder.decode(node.data.subarray(offset + 8, offset + 8 + length), { stream: true });
          offset += 8 + length + length % 2;
        }
        text += decoder.decode();
      } else text = decoder.decode(node.data);
      const lines = text.split("\0", 1)[0]!.split("\n");
      if (lines.at(-1) === "") lines.pop();
      for (const line of lines) comments.push(line);
    }
    return comments;
  }
  if (audio.format === "flac") {
    // SoX uses the first nonempty Vorbis comment block.
    for (const node of audio.nodes) {
      if (node.type !== "VORBIS_COMMENT") continue;
      const comments = node.fields?.comments as string[];
      if (comments.length) return comments;
    }
    return [];
  }
  if (audio.format === "ogg") {
    const { packets } = readOgg(audio.data);
    const first = packets[0]!;
    const comment = packets.find((packet, index) => index > 0 && packet.serial === first.serial)!.data;
    const records: string[] = [];
    await probeOggStreamSource({
      head: { size: first.data.length, async read(offset, length) { return first.data.subarray(offset, offset + length); } },
      comments: { size: comment.length, async read(offset, length) { return comment.subarray(offset, offset + length); } },
      granule: 0n,
      size: audio.data.length
    }, {
      signal,
      onComment({ offset, length }) {
        records.push(new TextDecoder().decode(comment.subarray(offset, offset + length)));
      }
    });
    return records;
  }
  if (audio.format === "mp3") {
    // SoX mp3-util.h id3tagmap order, independent of ID3 frame order.
    const labels: Record<string, string> = {
      title: "Title", artist: "Artist", album: "Album", track: "Tracknumber",
      date: "Year", genre: "Genre", comment: "Comment", disc: "Discnumber"
    };
    // ID3 text line breaks are spaces within a single SoX annotation record.
    return [
      ...Object.entries(labels).flatMap(([key, label]) => {
        let value = audio.tags[key];
        if (value === undefined) return [];
        // ID3v2.3 stores numeric genre references in parentheses; v2.4 text is literal.
        if (key === "genre" && audio.nodes.find(node => node.type === "ID3")?.fields?.version === 3)
          value = value.replace(/^\((\d+)\)$/, "$1");
        return `${label}=${value}`.replaceAll("\n", " ");
      }),
      ...Object.entries(audio.tags).flatMap(([key, value]) =>
        Object.hasOwn(labels, key) ? [] : `${key}=${value}`.replaceAll("\n", " "))
    ];
  }
  return Object.entries(audio.tags)
    .flatMap(([key, value]) => (key === "comment" ? value : `${key}=${value}`).split("\n"));
}
