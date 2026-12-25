use super::{
    InputTime, MediaInput,  avi_input, frame_output, media_format, media_stdin, mp4,
    read_media_stdin,  streaming_input,
};
#[path = "concat_manifest.rs"]
mod concat_manifest;

#[derive(Clone)]
pub(super) struct Chapter {
    pub id: i64,
    pub scale: u32,
    pub start: i64,
    pub end: i64,
    pub title: Option<String>,
}

pub(super) fn boolean(value: &str) -> Option<bool> {
    match value.to_ascii_lowercase().as_str() {
        "true" | "yes" | "y" | "on" | "enabled" => Some(true),
        "false" | "no" | "n" | "off" | "disabled" => Some(false),
        s => match s.parse::<i32>() { Ok(0) => Some(false), Ok(1) => Some(true), _ => None },
    }
}

pub(super) struct Error {
    pub message: String,
    pub status: i32,
}
impl From<String> for Error {
    fn from(message: String) -> Self {
        let status = if message == "Invalid data found when processing input" { 183 } else { 1 };
        Self { message, status }
    }
}
impl From<&str> for Error {
    fn from(message: &str) -> Self { message.to_owned().into() }
}

pub(super) fn concat_bytes(fs: &dyn crate::vfs::fuse::FuseFileSystem, budget: &crate::ExecutionBudget, cwd: &str, paths: &str, limit: usize) -> Result<Vec<u8>, Error> {
    let mut bytes = Vec::new();
    let mut paths = paths.split('|').filter(|s| !s.is_empty()).peekable();
    if paths.peek().is_none() { return Err("concat: no files".into()); }
    for path in paths {
        let full = crate::vfs::path::absolute_operand(cwd, path.strip_prefix("file:").unwrap_or(path));
        let mut part = crate::vfs::fuse_runtime::run_fuse_future(
            crate::vfs::fuse_runtime::read_fuse_file_stream(fs, &crate::vfs::stream_string_to_bytes(&full),
                &crate::vfs::fuse_runtime::FuseReadOptions {
                    resolution: budget.fuse_path_options(&full)?,
                    max_bytes: Some(limit.saturating_sub(bytes.len())),
                    ..Default::default()
                })
        ).map_err(|e| Error {
            status: 254,
            message: super::media_path_error(e, "readFile", &full),
        })?;
        for chunk in &mut part {
            let chunk = chunk?;
            bytes.extend_from_slice(&chunk);
        }
        part.close()?;
    }
    Ok(bytes)
}

pub(super) struct Reader<'a, 'b> {
    pub fs: &'a dyn crate::vfs::fuse::FuseFileSystem,
    pub budget: &'a crate::ExecutionBudget,
    pub cwd: &'a str,
    pub stdin: &'a mut super::super::CommandInput<'b>,
    pub memory: std::sync::Arc<crate::budget::alloc::AllocationScope>,
    pub auto_convert: bool,
    pub safe: bool,
    pub warnings: String,
    pub diagnostics: String,
}

impl Reader<'_, '_> {
    pub fn load(
        &mut self,
        path: &str,
        explicit: Option<&str>,
        (start, fps): (Option<u64>, Option<f64>),
        (pixel_format, size): (Option<&str>, Option<(usize, usize)>),
        limit: usize,
        retain: (bool, bool),
        depth: usize,
    ) -> Result<(MediaInput, InputTime), Error> {
        if depth >= 32 {
            return Err("concat input nesting exceeds limit".into());
        }
        if explicit == Some("lavfi") {
            return Ok((MediaInput::Bytes("lavfi", path.as_bytes().to_vec()), InputTime::default()));
        }
        let concat = path.strip_prefix("concat:");
        if explicit != Some("rawvideo") && concat.is_none() && let Some(pattern) = frame_output::sequence(path)? {
            return frame_output::ImageSequence::read(
                self.fs, self.budget,
                self.cwd,
                path,
                pattern,
                start,
                fps.unwrap_or(25.),
                limit,
            )
            .map(|seq|(MediaInput::Images(seq), InputTime::default())).map_err(Into::into);
        }
        let full = crate::vfs::path::absolute_operand(self.cwd, path.strip_prefix("file:").unwrap_or(path));
        let mut bytes = if let Some(paths) = concat {
            concat_bytes(self.fs, self.budget, self.cwd, paths, limit)?
        } else if media_stdin(path) {
            read_media_stdin(self.stdin)?
        } else {
            crate::vfs::fuse_runtime::run_fuse_future(crate::vfs::fuse_runtime::read_fuse_file(self.fs,
                &crate::vfs::stream_string_to_bytes(&full), &crate::vfs::fuse_runtime::FuseReadOptions {
                    resolution: self.budget.fuse_path_options(&full)?,
                    max_bytes: Some(limit.min(self.budget.limits.max_input_bytes)),
                    ..Default::default()
                })).map_err(|e| Error {
                status: 254,
                message: super::media_path_error(e, "readFile", &full),
            })?
        };
        if bytes.len() > limit {
            return Err("input byte limit exceeded".into());
        }
        if explicit == Some("rawvideo") {
            use super::png_pixels::Raster;
            let (width, height) = size.ok_or("Raw video input requires -video_size")?;
            if pixel_format != Some("rgb24") {
                return Err("Unsupported raw video input pixel format: expected rgb24".into());
            }
            let pixels = width.checked_mul(height).filter(|&n| n > 0)
                .ok_or("raw video dimensions exceed memory budget")?;
            let stride = pixels.checked_mul(3).ok_or("raw video dimensions exceed memory budget")?;
            if bytes.is_empty() || bytes.len() % stride != 0 {
                return Err("Truncated raw video frame".into());
            }
            let count = bytes.len() / stride;
            let decoded = pixels.checked_mul(4)
                .and_then(|n| n.checked_add(size_of::<Raster>()))
                .and_then(|n| n.checked_mul(count))
                .filter(|&n| n <= limit.saturating_sub(bytes.len()))
                .ok_or("raw video frames exceed memory budget")?;
            let _input_memory = self.memory.reserve_temporary(bytes.len())?;
            self.memory.reserve(decoded)?;
            let mut frames = Vec::with_capacity(count);
            for raw in bytes.chunks_exact(stride) {
                let mut pixels = Vec::with_capacity(pixels);
                for chunk in raw.chunks(3 * 4096) {
                    self.budget.check_cancelled()?;
                    pixels.extend(chunk.as_chunks::<3>().0.iter().map(|&[r, g, b]| [r, g, b, 255]));
                }
                frames.push(Raster {
                    width, height, pixels,
                    alpha: false, gray: false, density: 0, orientation: None,
                    page: Default::default(), properties: Default::default(),
                    quantum: None, resolution: Default::default(),
                });
            }
            return Ok((MediaInput::Images(frame_output::ImageSequence {
                frames, fps: fps.unwrap_or(25.),
            }), InputTime::default()));
        }
        if explicit == Some("concat") || explicit.is_none() && bytes.starts_with(b"ffconcat version 1.0") {
            let text = String::from_utf8_lossy(&bytes);
            let (parts, chapters) = concat_manifest::parse(&text, &full, self.safe, limit - bytes.len(), &mut self.diagnostics)?;
            let retained = parts.capacity() * size_of::<concat_manifest::File>()
                + chapters.capacity() * size_of::<Chapter>()
                + parts.iter().map(|f| f.path.capacity() + f.options.capacity() * size_of::<(String, String)>()
                    + f.options.iter().map(|(k,v)| k.capacity() + v.capacity()).sum::<usize>()).sum::<usize>();
            let limit = limit.checked_sub(bytes.len() + retained).ok_or("concat manifest exceeds memory budget")?;
            let (mut input, cut) = self.join(parts.into_iter(), limit, retain, depth)?;
            if let MediaInput::Joined(_, decoded) = &mut input { decoded.chapters = chapters; }
            return Ok((input, cut));
        }
        let id = media_format::detect(&bytes, path, explicit)?.ok_or_else(|| match explicit {
            Some(s) => format!("Unknown input format: '{s}' (AST not registered)"),
            None => format!("{path}: Unsupported input format (AST not registered)"),
        })?;
        if id == "image2" && super::exr::signature(&bytes) {super::exr::Image::read(&bytes,limit)?;}
        if id == "image2" && bytes.starts_with(b"qoif") {super::qoi::images(&bytes,limit)?;}
        if id == "image2" && super::netpbm::signature(&bytes) {super::ffmpeg_pnm::images(&bytes,limit)?;}
        match id {
            "aiff" if media_stdin(path) => {
                let doc=super::aiff::Document::read(&bytes,true,limit)?;
                let end=doc.offset+doc.data.len();
                // A pipe stops at its first sound chunk; later chunks cannot replace it.
                bytes.truncate(end);
            }
            "w64" if !bytes.starts_with(super::ffmpeg_wave::W64_RIFF) => return Err("Invalid Wave64 header".into()),
            "wav" if !bytes.starts_with(b"RIFF") => return Err("Invalid WAV file: missing RIFF WAVE signature".into()),
            "mpegts" => {
                mp4::mpegts_input::framing(&bytes)?;
            }
            "avi" => {
                avi_input::check_header(&bytes)?;
            }
            "flv" => {
                mp4::flv_input::tag_bytes(&bytes)?;
            }
            "mkv" | "webm" => {
                mp4::mkv_input::check_header(&bytes)?;
            }
            "dash" | "hls" => {
                let (kind, data) =
                    streaming_input::read(id, &bytes, &full, self.fs, self.budget)?.into_media(limit)?;
                return Ok((MediaInput::Bytes(kind, data), InputTime::default()));
            }
            _ => {}
        }
        Ok((MediaInput::Bytes(id, bytes), InputTime::default()))
    }

    fn join(
        &mut self,
        parts: impl Iterator<Item = concat_manifest::File>,
        limit: usize,
        retain: (bool, bool),
        depth: usize,
    ) -> Result<(MediaInput, InputTime), Error> {
        let mut inputs = Vec::new();
        let mut cuts = Vec::new();
        let mut timings = Vec::new();
        let mut remaining = limit;
        for concat_manifest::File {path, cut, duration, options: file_options} in parts {
            let options = (self.auto_convert, self.safe);
            (self.auto_convert, self.safe) = (true, true);
            let loaded = self.load(&path, None, (None, None), (None, None), remaining, retain, depth + 1);
            (self.auto_convert, self.safe) = options;
            let (mut input, inner_cut) = loaded?;
            let mut used = 0;
            if let MediaInput::Bytes("mp4" | "mov", bytes) = &mut input {
                mp4::movie(bytes)?;
                if let Some((_, value)) = file_options.iter().find(|(k, _)| k == "ignore_editlist") {
                    used += 1;
                    let ignore = boolean(value).ok_or_else(|| Error {message: format!("Unable to parse option value \"{value}\" as boolean"), status: 234})?;
                    if ignore { mp4::ignore_editlist(bytes, remaining)?; }
                }
            }
            if used < file_options.len() {
                let warning = format!("ffmpeg: Unused options for '{path}'.\n");
                if self.warnings.len() + warning.len() > remaining { return Err("concat diagnostics exceed memory budget".into()); }
                self.warnings.push_str(&warning);
            }
            // The concat demuxer must cut MP4 packets in their shared read order.
            // Cutting tracks separately loses preroll and cross-stream outpoints.
            cuts.push(if matches!(input, MediaInput::Bytes("mp4" | "mov", _) | MediaInput::Joined(..)) {
                inner_cut
            } else {
                let mut applied = inner_cut.then(cut);
                if let MediaInput::Bytes("wav" | "w64", bytes) = &input {
                    let wave = super::ffmpeg_wave::Wave::read(bytes)?;
                    let frames = wave.data.len() / wave.stride();
                    if matches!(wave.tag, 1 | 3 | 6 | 7) && applied.start.is_some_and(|s| (s * f64::from(wave.rate)).round() > frames as f64) && frames > 0 {
                        let packet = wave.packet_frames();
                        applied.start = Some(((frames - 1) / packet * packet) as f64 / f64::from(wave.rate));
                    }
                }
                applied
            });
            timings.push((cut, duration));
            remaining = remaining
                .checked_sub(input.byte_size() + size_of::<MediaInput>())
                .ok_or("input byte limit exceeded")?;
            inputs.push(input);
        }
        match inputs.len() {
            0 => Err("concatMp4 requires at least one input MediaDocument".into()),
            _ => {
                let mut decoded = mp4::mux::DecodedConcat::new(retain.0, retain.1);
                decoded.timings = Some(timings);
                decoded.auto_convert = self.auto_convert;
                let bytes = mp4::mux::assemble_segments(&inputs, &cuts, Some(&mut decoded), limit)?;
                Ok((MediaInput::Joined(bytes, decoded), InputTime::default()))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::vfs::fuse_runtime as fuse_io;
    use crate::vfs::stream_string_to_bytes as path_bytes;

    use crate::{commands::{archive::cmd_media_doc, structured::{JVal,parse_json_stream}}, vfs::{MemoryVfs}};

    #[test]
    fn concat_protocol_and_cropped_dimensions_match_native() {
        let JVal::Object(fixture) = parse_json_stream(include_str!("../../tests/fixtures/media-concat-protocol.json")).unwrap().remove(0) else {panic!("fixture")};
        let JVal::Object(inputs) = &fixture.iter().find(|(k,_)| k == "inputs").unwrap().1 else {panic!("inputs")};
        let JVal::Array(cases) = &fixture.iter().find(|(k,_)| k == "cases").unwrap().1 else {panic!("cases")};
        let fs = MemoryVfs::new().fuse();
        fuse_io::run_fuse_future(fuse_io::mkdir_fuse_path(&fs, b"/clips", &fuse_io::FuseMkdirPathOptions { recursive: true, mode: Some(0o755), ..Default::default() })).map(|_| ()).unwrap();
        for (name, value) in inputs {
            let JVal::Str(hex) = value else {panic!("hex")};
            fuse_io::run_fuse_future(fuse_io::write_fuse_file(&fs, &path_bytes(&format!("/clips/{name}")), &super::super::hex_dec(hex), &Default::default())).unwrap();
        }
        let mut failures = Vec::new();
        for case in cases {
            let JVal::Object(fields) = case else {panic!("case")};
            let field = |key| &fields.iter().find(|(k,_)| k == key).unwrap().1;
            let text = |key| match field(key) {JVal::Str(s) => s.as_str(), _ => panic!("text")};
            let JVal::Array(args) = field("args") else {panic!("args")};
            let args = args.iter().map(|v| match v {JVal::Str(s) => s.clone(), _ => panic!("arg")}).collect::<Vec<_>>();
            let r = cmd_media_doc(text("command"), &args, "", "/clips", &fs, &crate::ExecutionBudget::default());
            if r.exit_code != 0 || r.stdout != text("stdout") {
                failures.push(format!("{args:?}: {} {:?} != {:?}", r.stderr, r.stdout, text("stdout")));
                continue;
            }
            if let Some((_, JVal::Str(hash))) = fields.iter().find(|(k,_)| k == "sha256") {
                let actual = super::super::hex_enc(&super::super::sha256_bytes(&fuse_io::run_fuse_future(fuse_io::read_fuse_file(&fs, b"/clips/output", &Default::default())).unwrap()));
                if &actual != hash {failures.push(format!("{args:?}: decoded PCM differs"));}
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn container_chapter_preservation_matches_native() {
        let JVal::Object(fixture)=parse_json_stream(include_str!("../../tests/fixtures/chapter-preservation.json")).unwrap().remove(0) else {panic!("fixture")};
        let JVal::Object(inputs)=&fixture.iter().find(|(k,_)|k=="inputs").unwrap().1 else {panic!("inputs")};
        let JVal::Array(cases)=&fixture.iter().find(|(k,_)|k=="cases").unwrap().1 else {panic!("cases")};
        let fs=MemoryVfs::new().fuse();
        for (name,value) in inputs {let JVal::Str(hex)=value else{panic!("hex")};fuse_io::run_fuse_future(fuse_io::write_fuse_file(&fs, &path_bytes(&format!("/{name}")), &super::super::hex_dec(hex), &Default::default())).unwrap();}
        let mut failures=Vec::new();
        for case in cases {
            let JVal::Object(fields)=case else{panic!("case")};
            let field=|key|&fields.iter().find(|(k,_)|k==key).unwrap().1;
            let text=|key|match field(key){JVal::Str(s)=>s.as_str(),_=>panic!("text")};
            let JVal::Array(args)=field("args") else{panic!("args")};
            let args=args.iter().map(|v|match v{JVal::Str(s)=>s.clone(),_=>panic!("arg")}).collect::<Vec<_>>();
            let r=cmd_media_doc("ffmpeg",&args,"","/",&fs, &crate::ExecutionBudget::default());
            if fields.iter().any(|(k,_)|k=="error") {
                if r.exit_code==0 || !r.stderr.contains(text("error")) {failures.push(format!("{}: expected rejection: {}",text("name"),r.stderr));}
                continue;
            }
            if r.exit_code!=0 {failures.push(format!("{}: {}",text("name"),r.stderr));continue;}
            if fields.iter().any(|(k,_)|k=="metadata") {
                let bytes=fuse_io::run_fuse_future(fuse_io::read_fuse_file(&fs, b"/output", &Default::default())).unwrap();
                let value=String::from_utf8(bytes).unwrap();
                let chapters=value.find("[CHAPTER]").map_or("",|at|&value[at..]);
                if chapters!=text("metadata") {failures.push(format!("{}: metadata {chapters:?} != {:?}",text("name"),text("metadata")));}
            } else {
                fuse_io::run_fuse_future(fuse_io::write_fuse_file(&fs, b"/native", &super::super::hex_dec(text("native")), &Default::default())).unwrap();
                for path in ["native","output"] {
                    let r=cmd_media_doc("ffprobe",&["-show_chapters","-of","json",path].map(str::to_owned),"","/",&fs, &crate::ExecutionBudget::default());
                    let actual=parse_json_stream(&r.stdout).ok().and_then(|mut v|v.pop());
                    let expected=JVal::Object(vec![("chapters".into(),field("chapters").clone())]);
                    if r.exit_code!=0 || actual!=Some(expected) {failures.push(format!("{} ({path}): chapters differ: {} {}",text("name"),r.stderr,r.stdout));}
                    let r=cmd_media_doc("ffprobe",&["-select_streams","d","-show_packets","-show_entries","stream=codec_name,codec_type,codec_tag_string,time_base,start_pts,duration_ts:packet=pts,dts,duration","-of","json",path].map(str::to_owned),"","/",&fs, &crate::ExecutionBudget::default());
                    if parse_json_stream(&r.stdout).ok().and_then(|mut v|v.pop()).as_ref()!=Some(field("data")) {failures.push(format!("{} ({path}): data track differs: {}",text("name"),r.stdout));}
                    if fields.iter().any(|(k,_)|k=="audio") {
                        let r=cmd_media_doc("ffprobe",&["-select_streams","a:0","-show_packets","-show_entries","packet=pts,dts,duration","-of","json",path].map(str::to_owned),"","/",&fs, &crate::ExecutionBudget::default());
                        if parse_json_stream(&r.stdout).ok().and_then(|mut v|v.pop()).as_ref()!=Some(field("audio")) {failures.push(format!("{} ({path}): audio packets differ: {}",text("name"),r.stdout));}
                    }
                }
            }
        }
        assert!(failures.is_empty(),"{}",failures.join("\n"));
    }

    #[test]
    fn concat_chapter_containers_and_probes_match_native() {
        let JVal::Object(fixture)=parse_json_stream(include_str!("../../tests/fixtures/concat-chapter-containers.json")).unwrap().remove(0) else {panic!("fixture")};
        let JVal::Object(inputs)=&fixture.iter().find(|(k,_)|k=="inputs").unwrap().1 else {panic!("inputs")};
        let JVal::Array(cases)=&fixture.iter().find(|(k,_)|k=="cases").unwrap().1 else {panic!("cases")};
        let fs=MemoryVfs::new().fuse();
        for (name,value) in inputs {let JVal::Str(hex)=value else{panic!("hex")};fuse_io::run_fuse_future(fuse_io::write_fuse_file(&fs, &path_bytes(&format!("/{name}")), &super::super::hex_dec(hex), &Default::default())).unwrap();}
        let mut failures=Vec::new();
        for case in cases {
            let JVal::Object(fields)=case else{panic!("case")};
            let field=|key|&fields.iter().find(|(k,_)|k==key).unwrap().1;
            let text=|key|match field(key){JVal::Str(s)=>s.as_str(),_=>panic!("text")};
            let JVal::Array(args)=field("args") else{panic!("args")};
            let args=args.iter().map(|v|match v{JVal::Str(s)=>s.clone(),_=>panic!("arg")}).collect::<Vec<_>>();
            let output=args.last().unwrap();
            fuse_io::run_fuse_future(fuse_io::write_fuse_file(&fs, b"/list", text("list").as_bytes(), &Default::default())).unwrap();
            fuse_io::run_fuse_future(fuse_io::write_fuse_file(&fs, b"/native", &super::super::hex_dec(text("native")), &Default::default())).unwrap();
            let r=cmd_media_doc("ffmpeg",&args,"","/",&fs, &crate::ExecutionBudget::default());
            if r.exit_code!=0 {failures.push(format!("{}: {}",text("name"),r.stderr));continue;}
            for path in ["native",output] {
                let args=["-show_chapters","-of","json",path].map(str::to_owned);
                let r=cmd_media_doc("ffprobe",&args,"","/",&fs, &crate::ExecutionBudget::default());
                let actual=parse_json_stream(&r.stdout).ok().and_then(|mut v|v.pop());
                let expected=JVal::Object(vec![("chapters".into(),field("chapters").clone())]);
                if r.exit_code!=0 || actual!=Some(expected) {failures.push(format!("{} ({path}): chapters differ: {}",text("name"),r.stderr));}
            }
        }
        let JVal::Object(writers)=&fixture.iter().find(|(k,_)|k=="writers").unwrap().1 else{panic!("writers")};
        for (name,case) in writers {
            let JVal::Object(fields)=case else{panic!("writer")};
            let text=|key|match &fields.iter().find(|(k,_)|k==key).unwrap().1 {JVal::Str(s)=>s.as_str(),_=>panic!("text")};
            let JVal::Array(args)=&fields.iter().find(|(k,_)|k=="args").unwrap().1 else{panic!("args")};
            let args=args.iter().map(|v|match v{JVal::Str(s)=>s.clone(),_=>panic!("arg")}).collect::<Vec<_>>();
            fuse_io::run_fuse_future(fuse_io::write_fuse_file(&fs, &path_bytes(&format!("/{}",args.last().unwrap())), &super::super::hex_dec(text("input")), &Default::default())).unwrap();
            let r=cmd_media_doc("ffprobe",&args,"","/",&fs, &crate::ExecutionBudget::default());
            let matched=if args.iter().any(|a|a=="json") {parse_json_stream(&r.stdout).ok()==parse_json_stream(text("output")).ok()}else{r.stdout==text("output")};
            if r.exit_code!=0 || !matched {failures.push(format!("{name}: probe writer differs: {}",r.stderr));}
        }
        assert!(failures.is_empty(),"{}",failures.join("\n"));
    }

    #[test]
    fn concat_chapters_match_native_metadata_pcm_and_rejected_outputs() {
        let JVal::Object(fixture)=parse_json_stream(include_str!("../../tests/fixtures/concat-chapters.json")).unwrap().remove(0) else {panic!("fixture")};
        let JVal::Object(inputs)=&fixture.iter().find(|(k,_)|k=="inputs").unwrap().1 else {panic!("inputs")};
        let JVal::Array(cases)=&fixture.iter().find(|(k,_)|k=="cases").unwrap().1 else {panic!("cases")};
        let fs=MemoryVfs::new().fuse();
        for (name,value) in inputs {let JVal::Str(hex)=value else{panic!("hex")};fuse_io::run_fuse_future(fuse_io::write_fuse_file(&fs, &path_bytes(&format!("/{name}")), &super::super::hex_dec(hex), &Default::default())).unwrap();}
        let mut failures=Vec::new();
        for case in cases {
            let JVal::Object(fields)=case else{panic!("case")};
            let field=|key|fields.iter().find(|(k,_)|k==key).map(|(_,v)|v);
            let text=|key|match field(key){Some(JVal::Str(s))=>s.as_str(),_=>panic!("text")};
            let Some(JVal::Array(args))=field("args") else{panic!("args")};
            let args=args.iter().map(|v|match v{JVal::Str(s)=>s.clone(),_=>panic!("arg")}).collect::<Vec<_>>();
            let Some(JVal::Number(status,_))=field("exit") else{panic!("exit")};
            fuse_io::run_fuse_future(fuse_io::write_fuse_file(&fs, b"/list", text("list").as_bytes(), &Default::default())).unwrap();
            fuse_io::run_fuse_future(fuse_io::write_fuse_file(&fs, b"/output", b"keep", &Default::default())).unwrap();
            let r=cmd_media_doc("ffmpeg",&args,"","/",&fs, &crate::ExecutionBudget::default());
            let bytes=fuse_io::run_fuse_future(fuse_io::read_fuse_file(&fs, b"/output", &Default::default())).unwrap();
            let matches=if *status!=0. {bytes==super::super::hex_dec(text("output"))}
                else if let Some(JVal::Str(expected))=field("chapters") {String::from_utf8_lossy(&bytes).split("\n[CHAPTER]").skip(1).collect::<Vec<_>>().join("\n[CHAPTER]")==*expected}
                else {super::super::hex_enc(&crate::commands::archive::sha256_bytes(&bytes))==text("sha256")};
            if r.exit_code!=*status as i32 || !matches || matches!(field("error"),Some(JVal::Str(s)) if !r.stderr.contains(s)) {
                failures.push(format!("{}: status {} (expected {status}), output matches {matches}: {}",text("name"),r.exit_code,r.stderr));
            }
        }
        assert!(failures.is_empty(),"{}",failures.join("\n"));
    }

    #[test]
    fn concat_manifest_matches_native_syntax_and_preserves_rejected_output() {
        let JVal::Object(fixture)=parse_json_stream(include_str!("../../tests/fixtures/concat-manifests.json")).unwrap().remove(0) else {panic!("fixture")};
        let JVal::Object(inputs)=&fixture.iter().find(|(k,_)|k=="inputs").unwrap().1 else {panic!("inputs")};
        let JVal::Array(cases)=&fixture.iter().find(|(k,_)|k=="cases").unwrap().1 else {panic!("cases")};
        let fs=MemoryVfs::new().fuse();
        fuse_io::run_fuse_future(fuse_io::mkdir_fuse_path(&fs, b"/sub", &fuse_io::FuseMkdirPathOptions { recursive: true, mode: Some(0o755), ..Default::default() })).map(|_| ()).unwrap();
        for (name,value) in inputs {let JVal::Str(hex)=value else{panic!("hex")};fuse_io::run_fuse_future(fuse_io::write_fuse_file(&fs, &path_bytes(&format!("/{name}")), &super::super::hex_dec(hex), &Default::default())).unwrap();}
        let mut failures=Vec::new();
        for case in cases {
            let JVal::Object(fields)=case else{panic!("case")};
            let field=|key|&fields.iter().find(|(k,_)|k==key).unwrap().1;
            let text=|key|match field(key){JVal::Str(s)=>s.as_str(),_=>panic!("text")};
            let num=|key|match field(key){JVal::Number(n,_)=>*n as i32,_=>panic!("number")};
            fuse_io::run_fuse_future(fuse_io::write_fuse_file(&fs, b"/list", text("list").as_bytes(), &Default::default())).unwrap();
            fuse_io::run_fuse_future(fuse_io::write_fuse_file(&fs, b"/out.pcm", b"keep", &Default::default())).unwrap();
            let args=["-y","-f","concat","-safe",if num("safe")==0{"0"}else{"1"},"-i","list","-c:a","pcm_s16le","-f","s16le","out.pcm"].map(str::to_owned);
            let r=cmd_media_doc("ffmpeg",&args,"","/",&fs, &crate::ExecutionBudget::default());
            if num("exit")==0 {
                if r.exit_code!=0 || super::super::hex_enc(&super::super::sha256_bytes(&fuse_io::run_fuse_future(fuse_io::read_fuse_file(&fs, b"/out.pcm", &Default::default())).unwrap()))!=text("pcmSha256") {failures.push(format!("{}: PCM or status differs: {}",text("name"),r.stderr));}
            } else if r.exit_code!=num("exit") || fuse_io::run_fuse_future(fuse_io::read_fuse_file(&fs, b"/out.pcm", &Default::default())).unwrap()!=b"keep" || fields.iter().any(|(k,v)|k=="error" && matches!(v,JVal::Str(s) if !r.stderr.contains(s))) {
                failures.push(format!("{}: expected failure preserving output: {}",text("name"),r.stderr));
            }
        }
        assert!(failures.is_empty(),"{}",failures.join("\n"));
    }
}
