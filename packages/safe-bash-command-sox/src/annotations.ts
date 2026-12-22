import { probeOggStreamSource, readOgg, type AudioAst } from "@poe-code/audio-ast";

/** SoX prints annotation records, not the editor's normalized tag dictionary. */
export async function audioAnnotations(audio: AudioAst, signal: AbortSignal): Promise<string[]> {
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
  return Object.entries(audio.tags)
    .flatMap(([key, value]) => (key === "comment" ? value : `${key}=${value}`).split("\n"));
}
