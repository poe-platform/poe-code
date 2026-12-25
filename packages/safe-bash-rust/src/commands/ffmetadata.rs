use super::super::structured::JVal::{self, Number, Object, Str};
use super::super::structured::NumberText;
use super::media_probe::{self, ProbeOptions, Row};

struct Chapter {
    time_base: (i64, i64),
    start: i64,
    end: Option<i64>,
    tags: Vec<(String, JVal)>,
    header: u8,
}

pub(super) struct Document {
    tags: Vec<(String, JVal)>,
    streams: Vec<Vec<(String, JVal)>>,
    chapters: Vec<Chapter>,
}

impl Document {
    pub fn read(bytes: &[u8], mut limit: usize) -> Result<Self, &'static str> {
        // Reserve space for decoded text and the current unescaped key/value.
        limit = limit
            .checked_sub(bytes.len().saturating_mul(6))
            .ok_or("FFmetadata exceeds memory budget")?;
        let text = String::from_utf8_lossy(bytes);
        let text = text.trim_start_matches('\u{feff}');
        let mut doc = Self {
            tags: Vec::new(),
            streams: Vec::new(),
            chapters: Vec::new(),
        };
        let mut section = "global";
        let mut start = 0;
        // A physical newline following a backslash belongs to the metadata value.
        for end in (0..text.len())
            .filter(|&i| {
                matches!(text.as_bytes()[i], b'\r' | b'\n')
                    && (i == 0 || text.as_bytes()[i - 1] != b'\\')
            })
            .chain(std::iter::once(text.len()))
        {
            let line = &text[start..end];
            start = end + 1;
            if line.is_empty() || line.starts_with([';', '#']) {
                continue;
            }
            if line.starts_with("[STREAM]") {
                limit = limit
                    .checked_sub(size_of::<Vec<(String, JVal)>>())
                    .ok_or("FFmetadata exceeds memory budget")?;
                doc.streams.push(Vec::new());
                section = "stream";
                continue;
            }
            if line.starts_with("[CHAPTER]") {
                limit = limit
                    .checked_sub(size_of::<Chapter>())
                    .ok_or("FFmetadata exceeds memory budget")?;
                doc.chapters.push(Chapter {
                    time_base: (1, 1_000_000_000),
                    start: doc.chapters.last().and_then(|c| c.end).unwrap_or(0),
                    end: None,
                    tags: Vec::new(),
                    header: 0,
                });
                section = "chapter";
                continue;
            }
            let mut chars = line.chars();
            let mut key = String::new();
            let mut assignment = false;
            while let Some(c) = chars.next() {
                match c {
                    '=' => {
                        assignment = true;
                        break;
                    }
                    '\\' => {
                        if let Some(c) = chars.next() {
                            key.push(c);
                        }
                    }
                    _ => key.push(c),
                }
            }
            if !assignment {
                continue;
            }
            let mut value = String::new();
            while let Some(c) = chars.next() {
                let c = if c == '\\' {
                    let Some(c) = chars.next() else {
                        break;
                    };
                    c
                } else {
                    c
                };
                if c == '\0' {
                    break;
                }
                value.push(c);
            }
            let tags = match section {
                "stream" => doc.streams.last_mut().unwrap(),
                "chapter" => {
                    let chapter = doc.chapters.last_mut().unwrap();
                    if chapter.header == 0 {
                        chapter.header = 1;
                        if key == "TIMEBASE" {
                            let (num, den) = value
                                .split_once('/')
                                .ok_or("Invalid FFmetadata chapter time base")?;
                            let num = num
                                .parse()
                                .map_err(|_| "Invalid FFmetadata chapter time base")?;
                            let den = den
                                .parse()
                                .map_err(|_| "Invalid FFmetadata chapter time base")?;
                            if num <= 0 || den <= 0 {
                                return Err("Invalid FFmetadata chapter time base");
                            }
                            chapter.time_base = (num, den);
                            continue;
                        }
                    }
                    if chapter.header == 1 {
                        chapter.header = 2;
                        if key == "START"
                            && let Ok(value) = value.parse()
                        {
                            chapter.start = value;
                            continue;
                        }
                    }
                    if chapter.header == 2 {
                        chapter.header = 3;
                        if key == "END" {
                            chapter.end = value.parse().ok();
                        }
                        if chapter.end.is_some_and(|end| end < chapter.start) {
                            return Err("FFmetadata chapter end precedes start");
                        }
                        continue;
                    }
                    &mut chapter.tags
                }
                _ => &mut doc.tags,
            };
            limit = limit
                .checked_sub(
                    key.len()
                        .saturating_add(value.len())
                        .saturating_add(size_of::<(String, JVal)>()),
                )
                .ok_or("FFmetadata exceeds memory budget")?;
            // FFmpeg dictionaries replace keys case-insensitively, keeping the new spelling.
            if let Some(index) = tags
                .iter()
                .position(|(name, _)| name.eq_ignore_ascii_case(&key))
            {
                tags.swap_remove(index);
            }
            tags.push((key, Str(value)));
        }
        Ok(doc)
    }

    pub fn report(
        &self,
        filename: &str,
        bytes: usize,
        forced: bool,
        mut opts: ProbeOptions<'_>,
    ) -> Result<String, &'static str> {
        let select = opts.select;
        if opts.show.contains("packet") && opts.show.contains("frame") {
            opts.show.remove("packet");
            opts.show.remove("frame");
            opts.show.insert("packet_frame");
        }
        media_probe::report(opts, |section| match section {
            "stream" => Box::new(
                self.streams
                    .iter()
                    .enumerate()
                    .filter(move |(index, _)| media_probe::selected(select, "data", *index, *index))
                    .map(|(index, tags)| {
                        let mut row = vec![
                            ("index", Number(index as f64, None)),
                            ("codec_type", Str("data".into())),
                            ("codec_tag_string", Str("[0][0][0][0]".into())),
                            ("codec_tag", Str("0x0000".into())),
                            ("r_frame_rate", Str("0/0".into())),
                            ("avg_frame_rate", Str("0/0".into())),
                            ("time_base", Str("1/1000000".into())),
                            ("disposition", Object(media_probe::disposition(false))),
                        ];
                        if !tags.is_empty() {
                            row.push(("tags", Object(tags.clone())));
                        }
                        row
                    }),
            ),
            "chapter" => Box::new(self.chapters.iter().enumerate().map(|(id, chapter)| {
                let end = chapter.end.unwrap_or(chapter.start);
                let scale = chapter.time_base.0 as f64 / chapter.time_base.1 as f64;
                let mut row: Row = vec![
                    ("id", Number(id as f64, None)),
                    (
                        "time_base",
                        Str(format!("{}/{}", chapter.time_base.0, chapter.time_base.1)),
                    ),
                    (
                        "start",
                        Number(
                            chapter.start as f64,
                            Some(std::sync::Arc::new(NumberText::Literal(
                                chapter.start.to_string().into(),
                            ))),
                        ),
                    ),
                    (
                        "start_time",
                        Str(format!("{:.6}", chapter.start as f64 * scale)),
                    ),
                    (
                        "end",
                        Number(
                            end as f64,
                            Some(std::sync::Arc::new(NumberText::Literal(
                                end.to_string().into(),
                            ))),
                        ),
                    ),
                    ("end_time", Str(format!("{:.6}", end as f64 * scale))),
                ];
                if !chapter.tags.is_empty() {
                    row.push(("tags", Object(chapter.tags.clone())));
                }
                row
            })),
            "format" => {
                let mut row = vec![
                    ("filename", Str(filename.into())),
                    ("nb_streams", Number(self.streams.len() as f64, None)),
                    ("nb_programs", Number(0., None)),
                    ("nb_stream_groups", Number(0., None)),
                    ("format_name", Str("ffmetadata".into())),
                    ("format_long_name", Str("FFmpeg metadata in text".into())),
                ];
                let duration = self.chapters.last().and_then(|c| {
                    c.end
                        .map(|end| end as f64 * c.time_base.0 as f64 / c.time_base.1 as f64)
                });
                if let Some(duration) = duration.filter(|&duration| duration > 0.) {
                    row.push(("duration", Str(format!("{duration:.6}"))));
                    row.push((
                        "bit_rate",
                        Str(format!("{}", (bytes as f64 * 8. / duration) as u64)),
                    ));
                }
                row.push(("size", Str(bytes.to_string())));
                row.push(("probe_score", Number(if forced { 0. } else { 100. }, None)));
                if !self.tags.is_empty() {
                    row.push(("tags", Object(self.tags.clone())));
                }
                Box::new(std::iter::once(row))
            }
            _ => Box::new(std::iter::empty()),
        })
    }
}
