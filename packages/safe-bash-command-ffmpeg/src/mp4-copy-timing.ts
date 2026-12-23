import type { MediaBudgetTracker, MediaDocument } from "@poe-code/mp4-ast";

export function copyMp4PacketTiming(
  doc: MediaDocument,
  codecs: { audio: string | undefined; video: string | undefined },
  budget: MediaBudgetTracker
): MediaDocument {
  if ((codecs.audio !== "copy" && codecs.video !== "copy") || doc.isFragmented ||
      (doc.containerFormat !== "mp4" && doc.containerFormat !== "mov")) return doc;
  return { ...doc, tracks: doc.tracks.map(track => {
    budget.checkCpu();
    if ((track.type !== "audio" && track.type !== "video") || codecs[track.type] !== "copy") return track;
    const last = track.samples.at(-1);
    const edits = track.editList;
    if (!last || !edits?.length || edits.filter(edit => edit.mediaTime >= 0).length !== 1) return track;
    let ticks = 0;
    for (const sample of track.samples) {
      budget.checkCpu();
      // Composition offsets use the sample-table duration instead of the MOV
      // demuxer's final index-entry duration.
      if (sample.cts !== 0) return track;
      ticks += sample.duration;
    }
    let offset = 0;
    for (const edit of edits) {
      if (edit.mediaTime >= 0) { offset -= edit.mediaTime; break; }
      offset += Math.round(edit.segmentDuration * track.timescale / doc.timescale);
    }
    const span = Math.min(track.duration, ticks) - (last.dts + offset);
    const codec = track.codecDescriptions[last.sampleDescriptionIndex - 1];
    // A nonpositive final index span has no packet duration. AAC's parser
    // supplies its codec frame size; a positive span retains a partial frame.
    const duration = span > 0 ? span : track.type === "audio" && codec?.samplesPerFrame
      ? Math.round(codec.samplesPerFrame * track.timescale / (codec.sampleRate ?? track.timescale)) : last.duration;
    if (duration === last.duration) return track;
    const delta = duration - last.duration;
    return { ...track, duration: track.duration + delta,
      samples: track.samples.map(sample => {
        budget.checkCpu();
        return sample === last ? { ...sample, duration } : sample;
      }),
      editList: edits.map(edit => edit.mediaTime < 0 ? edit : { ...edit,
        segmentDuration: Math.max(0, edit.segmentDuration + Math.round(delta * doc.timescale / track.timescale))
      })
    };
  }) };
}
