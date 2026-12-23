/** NUL-terminated scheme and value in a track's udta/kind full box. */
export const mp4ForcedSubtitleRole = new TextEncoder().encode('urn:mpeg:dash:role:2011\0forced-subtitle\0');

/** Shared MP4 item names and ffprobe tag names. */
export const mp4TextMetadataKeys: Readonly<Record<string, 'title' | 'artist' | 'albumArtist' | 'composer' | 'album' | 'date' | 'comment' | 'genre' | 'encoder' | 'description' | 'copyright'>> = {
  '©nam': 'title', '©ART': 'artist', aART: 'albumArtist', '©wrt': 'composer', '©alb': 'album', '©day': 'date', '©cmt': 'comment', '©gen': 'genre', '©too': 'encoder', desc: 'description', cprt: 'copyright'
};
export const mp4ProbeMetadataKeys = {
  title: 'title', artist: 'artist', albumArtist: 'album_artist', composer: 'composer',
  album: 'album', date: 'date', comment: 'comment', genre: 'genre', encoder: 'encoder',
  compilation: 'compilation', copyright: 'copyright', description: 'description',
  trackNumber: 'track', discNumber: 'disc'
} as const;

export const id3PictureTypes = [
  "Other", "32x32 pixels 'file icon' (PNG only)", "Other file icon", "Cover (front)",
  "Cover (back)", "Leaflet page", "Media (e.g. label side of CD)", "Lead artist/lead performer/soloist",
  "Artist/performer", "Conductor", "Band/Orchestra", "Composer", "Lyricist/text writer",
  "Recording Location", "During recording", "During performance", "Movie/video screen capture",
  "A bright coloured fish", "Illustration", "Band/artist logotype", "Publisher/Studio logotype"
];
