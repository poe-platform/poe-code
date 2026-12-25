//! Bounded baseline JPEG coefficient rotation; never reconstructs or requantizes pixels.
use crate::ExecutionBudget;
use crate::budget::alloc::AllocationScope;
use crate::shell::builtins::BuiltinOutcome;
use crate::vfs::fuse::{FuseFileSystem, FuseMutationOptions, FusePublicationOptions};
use crate::vfs::fuse_runtime::{
    FuseReadOptions, read_fuse_file, resolve_fuse_publication_target, run_fuse_future,
};
use mcp_protocol_rust::cooperate::{block_on, yield_now};
use terminal_png_rust::jpeg::ZIGZAG;

const BAD: &str = "Malformed or unsupported JPEG (8-bit Huffman baseline JPEG required)";
const HELP: &str = "Usage: jpegtran -copy (all | none) -rotate 90 (-trim | -perfect) -outfile OUTPUT INPUT\nRotate baseline JPEG coefficients 90 degrees clockwise without pixel re-encoding.\n-trim removes incomplete bottom MCU rows; -perfect rejects them.\n-copy all preserves APP/COM metadata, including Orientation and thumbnails unchanged.\n-copy none retains only JFIF and Adobe color interpretation.\n";

pub(super) fn execute(
    args: &[String],
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let result = (|| -> Result<String, String> {
        budget.check_cancelled()?;
        if args.len() == 1 {
            match args[0].as_str() {
                "-help" | "--help" => return Ok(HELP.into()),
                "-version" | "--version" => {
                    return Ok("jpegtran (Safe Bash coefficient rotation) 1\n".into());
                }
                _ => {}
            }
        }
        let (mut copy, mut perfect, mut rotate, mut input, mut output) =
            (None, None, false, None, None);
        let mut args = args.iter();
        while let Some(arg) = args.next() {
            match arg.as_str() {
                "-copy" if copy.is_none() => {
                    copy = Some(match args.next().map(String::as_str) {
                        Some("all") => true,
                        Some("none") => false,
                        _ => return Err("Only -copy all or none is supported".into()),
                    })
                }
                "-rotate" if !rotate => {
                    if args.next().map(String::as_str) != Some("90") {
                        return Err("Only -rotate 90 is supported".into());
                    }
                    rotate = true;
                }
                "-trim" | "-perfect" if perfect.is_none() => perfect = Some(arg == "-perfect"),
                "-outfile" if output.is_none() => output = args.next(),
                _ if !arg.starts_with('-') && input.is_none() => input = Some(arg),
                _ => return Err(format!("Unsupported argument: {arg}")),
            }
        }
        let (Some(copy), Some(perfect), true, Some(input), Some(output)) =
            (copy, perfect, rotate, input, output)
        else {
            return Err(HELP.trim().into());
        };
        let input = crate::vfs::path::absolute_operand(cwd, input);
        let output = crate::vfs::path::absolute_operand(cwd, output);
        let memory = budget.alloc_guard.scope();
        let bytes = run_fuse_future(read_fuse_file(
            fs,
            &crate::vfs::stream_string_to_bytes(&input),
            &FuseReadOptions {
                resolution: budget.fuse_path_options(&input)?,
                max_bytes: Some(budget.limits.max_input_bytes.min(32 << 20)),
                ..Default::default()
            },
        ))?;
        memory.reserve(bytes.len())?;
        let bytes = block_on(rotate_jpeg(&bytes, perfect, copy, budget, &memory))?;
        let mut resolution = budget.fuse_path_options(&output)?;
        resolution.follow_final = false;
        let mut target = resolve_fuse_publication_target(
            fs,
            &crate::vfs::stream_string_to_bytes(&output),
            &resolution,
        )?;
        let result = (|| {
            if let Some(entry) = &target.entry
                && (entry.stat.metadata.kind != crate::vfs::VfsEntryKind::File
                    || entry.stat.revision.is_none())
            {
                return Err("Output must be a regular file with atomic publication support".into());
            }
            budget.check_cancelled()?;
            budget.add_output_bytes(bytes.len())?;
            let options = FusePublicationOptions {
                mutation: FuseMutationOptions {
                    operation: resolution.operation,
                    ancestors: &target.ancestors,
                    ..Default::default()
                },
                expected: target.entry.as_ref().and_then(|e| e.stat.revision.clone()),
                mode: target.entry.as_ref().map(|e| e.stat.metadata.mode & 0o7777),
                max_bytes: Some(budget.limits.max_output_bytes.min(64 << 20) as u64),
                ..Default::default()
            };
            let published = run_fuse_future(fs.publish(
                target.parent,
                &target.name,
                Box::new(super::FuseBytesSource::new(bytes)),
                &options,
            ))?;
            fs.forget(published.entry.ino, 1)
        })();
        let cleanup = target.forget();
        result.and(cleanup)?;
        Ok(String::new())
    })();
    match result {
        Ok(stdout) => BuiltinOutcome {
            stdout,
            stderr: String::new(),
            exit_code: 0,
        },
        Err(error) => BuiltinOutcome {
            stdout: String::new(),
            stderr: format!("jpegtran: {error}\n"),
            exit_code: 1,
        },
    }
}

struct Reader<'a> {
    data: &'a [u8],
    buffer: u8,
    bits: u8,
}
impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], String> {
        let (head, tail) = self.data.split_at_checked(n).ok_or(BAD)?;
        self.data = tail;
        Ok(head)
    }
    fn byte(&mut self) -> Result<u8, String> {
        Ok(self.take(1)?[0])
    }
    fn word(&mut self) -> Result<usize, String> {
        Ok(u16::from_be_bytes(self.take(2)?.try_into().unwrap()) as usize)
    }
    fn bit(&mut self) -> Result<usize, String> {
        if self.bits == 0 {
            self.buffer = self.byte()?;
            if self.buffer == 255 && self.byte()? != 0 {
                return Err(BAD.into());
            }
            self.bits = 8;
        }
        self.bits -= 1;
        Ok(((self.buffer >> self.bits) & 1) as usize)
    }
    fn signed(&mut self, n: u8) -> Result<i32, String> {
        let mut value = 0;
        for _ in 0..n {
            value = value * 2 + self.bit()? as i32;
        }
        Ok(if n > 0 && value < 1 << (n - 1) {
            value - ((1 << n) - 1)
        } else {
            value
        })
    }
    fn symbol(&mut self, table: Option<&Huffman>) -> Result<u8, String> {
        let table = table.ok_or(BAD)?;
        let (mut code, mut first, mut offset) = (0, 0, 0);
        for &count in table.counts {
            code = code * 2 + self.bit()?;
            let count = count as usize;
            if code >= first && code < first + count {
                return Ok(table.symbols[offset + code - first]);
            }
            first = (first + count) * 2;
            offset += count;
        }
        Err(BAD.into())
    }
    fn align(&mut self) -> Result<(), String> {
        let mask = ((1_u16 << self.bits) - 1) as u8;
        if self.buffer & mask != mask {
            return Err(BAD.into());
        }
        self.bits = 0;
        Ok(())
    }
}
struct Huffman<'a> {
    counts: &'a [u8],
    symbols: &'a [u8],
}
struct Component {
    id: u8,
    h: usize,
    v: usize,
    q: usize,
    cols: usize,
    blocks: Vec<[i16; 64]>,
}

async fn rotate_jpeg(
    bytes: &[u8],
    perfect: bool,
    copy: bool,
    budget: &ExecutionBudget,
    memory: &AllocationScope,
) -> Result<Vec<u8>, String> {
    let mut reader = Reader {
        data: bytes,
        buffer: 0,
        bits: 0,
    };
    if reader.word()? != 0xffd8 {
        return Err(BAD.into());
    }
    let mut quant: [Option<[u16; 64]>; 4] = [None; 4];
    let mut tables: [Option<Huffman>; 32] = std::array::from_fn(|_| None);
    let mut components: Vec<Component> = vec![];
    let mut out = Writer {
        bytes: vec![],
        buffer: 0,
        bits: 0,
        limit: budget.limits.max_output_bytes.min(64 << 20),
        memory,
    };
    out.put(&[255, 0xd8])?;
    let (mut width, mut height, mut mh, mut mv, mut cols, mut rows, mut restart) =
        (0, 0, 0, 0, 0, 0, 0);
    let mut scanned = false;
    loop {
        budget.tick_loop()?;
        yield_now().await;
        if reader.byte()? != 255 {
            return Err(BAD.into());
        }
        let mut marker = reader.byte()?;
        while marker == 255 {
            marker = reader.byte()?;
        }
        if marker == 0xd9 {
            if !scanned || !reader.data.is_empty() {
                return Err(BAD.into());
            }
            break;
        }
        let size = reader.word()?.checked_sub(2).ok_or(BAD)?;
        let payload = reader.take(size)?;
        let mut segment = Reader {
            data: payload,
            buffer: 0,
            bits: 0,
        };
        match marker {
            0xe0..=0xef | 0xfe => {
                if copy {
                    out.segment(marker, payload)?;
                } else if marker == 0xe0 && payload.len() >= 14 && payload.starts_with(b"JFIF\0") {
                    // JFIF selects YCbCr even with RGB IDs; omit density and thumbnail.
                    out.segment(marker, b"JFIF\0\x01\x01\x00\x00\x01\x00\x01\x00\x00")?;
                } else if marker == 0xee && payload.len() >= 12 && payload.starts_with(b"Adobe") {
                    out.segment(marker, &payload[..12])?;
                }
                continue;
            }
            0xdb if !scanned => {
                while !segment.data.is_empty() {
                    let info = segment.byte()?;
                    let (precision, id) = (info >> 4, (info & 15) as usize);
                    if precision > 1 || id > 3 {
                        return Err(BAD.into());
                    }
                    let mut values = [0; 64];
                    for k in ZIGZAG {
                        values[k] = if precision == 0 {
                            segment.byte()? as u16
                        } else {
                            segment.word()? as u16
                        };
                        if values[k] == 0 {
                            return Err(BAD.into());
                        }
                    }
                    quant[id] = Some(values);
                }
            }
            0xc4 if !scanned => {
                while !segment.data.is_empty() {
                    let id = segment.byte()? as usize;
                    if id & !0x13 != 0 {
                        return Err(BAD.into());
                    }
                    let counts = segment.take(16)?;
                    let (mut total, mut available) = (0, 1_i32);
                    for &count in counts {
                        total += count as usize;
                        available = available * 2 - count as i32;
                        if available <= 0 {
                            return Err(BAD.into());
                        }
                    }
                    if total == 0 || total > 256 {
                        return Err(BAD.into());
                    }
                    let symbols = segment.take(total)?;
                    let mut seen = [false; 256];
                    for &s in symbols {
                        if seen[s as usize]
                            || if id < 16 {
                                s > 11
                            } else {
                                s & 15 > 10 || s & 15 == 0 && s != 0 && s != 240
                            }
                        {
                            return Err(BAD.into());
                        }
                        seen[s as usize] = true;
                    }
                    tables[id] = Some(Huffman { counts, symbols });
                }
            }
            0xc0 if components.is_empty() => {
                if segment.byte()? != 8 {
                    return Err(BAD.into());
                }
                height = segment.word()?;
                width = segment.word()?;
                let n = segment.byte()? as usize;
                if width == 0 || height == 0 || !(1..=4).contains(&n) || size != 6 + 3 * n {
                    return Err(BAD.into());
                }
                for _ in 0..n {
                    let id = segment.byte()?;
                    let hv = segment.byte()?;
                    let (h, v, q) = (
                        (hv >> 4) as usize,
                        (hv & 15) as usize,
                        segment.byte()? as usize,
                    );
                    if !(1..=4).contains(&h)
                        || !(1..=4).contains(&v)
                        || q > 3
                        || components.iter().any(|c| c.id == id)
                    {
                        return Err(BAD.into());
                    }
                    mh = mh.max(h);
                    mv = mv.max(v);
                    components.push(Component {
                        id,
                        h,
                        v,
                        q,
                        cols: 0,
                        blocks: vec![],
                    });
                }
                let per_mcu: usize = components.iter().map(|c| c.h * c.v).sum();
                if per_mcu > 10 || n == 1 && (mh != 1 || mv != 1) {
                    return Err(BAD.into());
                }
                if perfect && height % (mv * 8) != 0 {
                    return Err("Transformation is not perfect: incomplete bottom MCU edge".into());
                }
                if height < mv * 8 {
                    return Err("No complete MCU rows remain after trimming".into());
                }
                cols = width.div_ceil(mh * 8);
                rows = height.div_ceil(mv * 8);
                let blocks = cols * rows * per_mcu;
                if blocks > 524288 {
                    return Err("maxBlocks / maxCoefficientBytes limit exceeded".into());
                }
                memory.reserve(blocks * 128)?;
                for c in &mut components {
                    c.cols = cols * c.h;
                    c.blocks = vec![[0; 64]; c.cols * rows * c.v];
                }
            }
            0xdd if !scanned && size == 2 => restart = segment.word()?,
            0xda if !components.is_empty() && !scanned => {
                let n = segment.byte()? as usize;
                if n != components.len() || size != 4 + 2 * n {
                    return Err(BAD.into());
                }
                let mut ordered = vec![];
                for _ in 0..n {
                    let id = segment.byte()?;
                    let c = components.iter().position(|c| c.id == id).ok_or(BAD)?;
                    let selectors = segment.byte()?;
                    let (dc, ac) = ((selectors >> 4) as usize, 16 + (selectors & 15) as usize);
                    if ordered.iter().any(|&(index, _, _)| index == c)
                        || dc > 3
                        || ac > 19
                        || quant[components[c].q].is_none()
                    {
                        return Err(BAD.into());
                    }
                    ordered.push((c, dc, ac));
                }
                if segment.take(3)? != [0, 63, 0] {
                    return Err(BAD.into());
                }
                let mut predictors = [0_i32; 4];
                for mcu in 0..cols * rows {
                    budget.tick_loop()?;
                    if mcu % 64 == 0 {
                        yield_now().await;
                    }
                    if restart > 0 && mcu > 0 && mcu % restart == 0 {
                        reader.align()?;
                        if reader.byte()? != 255
                            || reader.byte()? != 0xd0 + ((mcu / restart - 1) & 7) as u8
                        {
                            return Err(BAD.into());
                        }
                        predictors.fill(0);
                    }
                    for &(index, dc, ac) in &ordered {
                        let c = &mut components[index];
                        for y in 0..c.v {
                            for x in 0..c.h {
                                let block = &mut c.blocks
                                    [(mcu / cols * c.v + y) * c.cols + mcu % cols * c.h + x];
                                let size = reader.symbol(tables[dc].as_ref())?;
                                predictors[index] += reader.signed(size)?;
                                if !(-2048..=2047).contains(&predictors[index]) {
                                    return Err(BAD.into());
                                }
                                block[0] = predictors[index] as i16;
                                let mut k = 1;
                                while k < 64 {
                                    let symbol = reader.symbol(tables[ac].as_ref())?;
                                    let (run, size) = ((symbol >> 4) as usize, symbol & 15);
                                    if size == 0 {
                                        if run == 0 {
                                            break;
                                        }
                                        k += 16;
                                        if run != 15 || k > 64 {
                                            return Err(BAD.into());
                                        }
                                    } else {
                                        k += run;
                                        if k >= 64 {
                                            return Err(BAD.into());
                                        }
                                        block[ZIGZAG[k]] = reader.signed(size)? as i16;
                                        k += 1;
                                    }
                                }
                            }
                        }
                    }
                }
                reader.align()?;
                scanned = true;
            }
            _ => return Err(BAD.into()),
        }
        if !segment.data.is_empty() {
            return Err(BAD.into());
        }
    }
    for (id, q) in quant.iter().enumerate() {
        let Some(q) = q else {
            continue;
        };
        let precision = u8::from(q.iter().any(|&v| v > 255));
        let mut payload = vec![id as u8 | precision << 4];
        for k in ZIGZAG {
            let value = q[(k % 8) * 8 + k / 8];
            if precision != 0 {
                payload.push((value >> 8) as u8);
            }
            payload.push(value as u8);
        }
        out.segment(0xdb, &payload)?;
    }
    let out_width = height / (mv * 8) * mv * 8;
    let mut frame = vec![
        8,
        (width >> 8) as u8,
        width as u8,
        (out_width >> 8) as u8,
        out_width as u8,
        components.len() as u8,
    ];
    for c in &components {
        frame.extend([c.id, (c.v * 16 + c.h) as u8, c.q as u8]);
    }
    out.segment(0xc0, &frame)?;
    // Complete fixed tables allow symbols introduced by transposition even when
    // the source used optimized tables. No coefficient values are changed.
    let mut huffman = vec![0; 17];
    huffman[4] = 12;
    huffman.extend(0..12);
    let mut ac = vec![0, 240];
    for run in 0..16 {
        for size in 1..=10 {
            ac.push(run * 16 + size);
        }
    }
    let mut counts = [0; 17];
    counts[0] = 16;
    counts[8] = ac.len() as u8;
    huffman.extend(counts);
    huffman.extend(&ac);
    out.segment(0xc4, &huffman)?;
    let mut scan = vec![components.len() as u8];
    for c in &components {
        scan.extend([c.id, 0]);
    }
    scan.extend([0, 63, 0]);
    out.segment(0xda, &scan)?;
    let mut codes = [0; 256];
    for (i, &s) in ac.iter().enumerate() {
        codes[s as usize] = i as u16;
    }
    let out_cols = out_width / (mv * 8);
    let mut predictors = [0; 4];
    for my in 0..cols {
        for mx in 0..out_cols {
            budget.tick_loop()?;
            if (my * out_cols + mx) % 64 == 0 {
                yield_now().await;
            }
            for (index, c) in components.iter().enumerate() {
                for y in 0..c.h {
                    for x in 0..c.v {
                        let src_x = my * c.h + y;
                        let src_y = out_cols * c.v - 1 - (mx * c.v + x);
                        let block = &c.blocks[src_y * c.cols + src_x];
                        let dc = block[0] as i32;
                        let diff = dc - predictors[index];
                        predictors[index] = dc;
                        let size = magnitude(diff);
                        if size > 11 {
                            return Err(BAD.into());
                        }
                        out.write(size as u16, 4)?;
                        out.amplitude(diff, size)?;
                        let mut run = 0;
                        for k in ZIGZAG.into_iter().skip(1) {
                            let (u, v) = (k % 8, k / 8);
                            let value = block[u * 8 + v] as i32 * if u % 2 == 0 { 1 } else { -1 };
                            if value == 0 {
                                run += 1;
                                continue;
                            }
                            while run >= 16 {
                                out.write(codes[240], 8)?;
                                run -= 16;
                            }
                            let size = magnitude(value);
                            out.write(codes[run * 16 + size as usize], 8)?;
                            out.amplitude(value, size)?;
                            run = 0;
                        }
                        if run > 0 {
                            out.write(codes[0], 8)?;
                        }
                    }
                }
            }
        }
    }
    if out.bits > 0 {
        out.write((1 << (8 - out.bits)) - 1, 8 - out.bits)?;
    }
    out.put(&[255, 0xd9])?;
    budget.check_cancelled()?;
    Ok(out.bytes)
}

fn magnitude(value: i32) -> u8 {
    (32 - value.unsigned_abs().leading_zeros()) as u8
}
struct Writer<'a> {
    bytes: Vec<u8>,
    buffer: u8,
    bits: u8,
    limit: usize,
    memory: &'a AllocationScope,
}
impl Writer<'_> {
    fn put(&mut self, bytes: &[u8]) -> Result<(), String> {
        if bytes.len() > self.limit.saturating_sub(self.bytes.len()) {
            return Err("maxOutputBytes limit exceeded".into());
        }
        let end = self.bytes.len() + bytes.len();
        if end > self.bytes.capacity() {
            let capacity = end.div_ceil(16384).saturating_mul(16384).min(self.limit);
            self.memory.reserve(capacity - self.bytes.capacity())?;
            self.bytes
                .try_reserve_exact(capacity - self.bytes.len())
                .map_err(|_| "JPEG output allocation failed")?;
        }
        self.bytes.extend_from_slice(bytes);
        Ok(())
    }
    fn segment(&mut self, marker: u8, payload: &[u8]) -> Result<(), String> {
        self.put(&[255, marker])?;
        self.put(&((payload.len() + 2) as u16).to_be_bytes())?;
        self.put(payload)
    }
    fn write(&mut self, value: u16, count: u8) -> Result<(), String> {
        for i in (0..count).rev() {
            self.buffer = (self.buffer << 1) | ((value >> i) & 1) as u8;
            self.bits += 1;
            if self.bits == 8 {
                self.put(&[self.buffer])?;
                if self.buffer == 255 {
                    self.put(&[0])?;
                }
                self.bits = 0;
                self.buffer = 0;
            }
        }
        Ok(())
    }
    fn amplitude(&mut self, value: i32, size: u8) -> Result<(), String> {
        self.write(
            (if value < 0 {
                value + (1 << size) - 1
            } else {
                value
            }) as u16,
            size,
        )
    }
}
