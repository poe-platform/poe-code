// RFC 1951 encoding with the match selection, block boundaries, and tree tie breaks
// of zlib's compression levels (the production JavaScript codec uses pako).
pub const LEN_BASE: [u16; 29] = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
    163, 195, 227, 258,
];
pub const LEN_EXTRA: [u8; 29] = [
    0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
pub const DIST_BASE: [u16; 30] = [
    1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537,
    2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
pub const DIST_EXTRA: [u8; 30] = [
    0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13,
    13,
];

// RFC 1951: pack fields least-significant bit first, Huffman codes most-significant bit first.
struct DeflateWriter {
    bytes: Vec<u8>,
    pending: u32,
    bits: u8,
}

impl DeflateWriter {
    fn bits(&mut self, value: u16, count: u8) {
        self.pending |= (value as u32) << self.bits;
        self.bits += count;
        while self.bits >= 8 {
            self.bytes.push(self.pending as u8);
            self.pending >>= 8;
            self.bits -= 8;
        }
    }

    fn symbol(&mut self, symbol: u16) {
        let (code, count) = match symbol {
            0..=143 => (0x30 + symbol, 8),
            144..=255 => (0x190 + symbol - 144, 9),
            256..=279 => (symbol - 256, 7),
            _ => (0xc0 + symbol - 280, 8),
        };
        self.bits(code.reverse_bits() >> (16 - count), count);
    }
}

// Mermaid writes one fixed Huffman block, matching runs at distances 1 and 4.
pub fn pixel_runs(data: &[u8], header: Vec<u8>) -> Vec<u8> {
    let mut w = DeflateWriter {
        bytes: header,
        bits: 0,
        pending: 0,
    };
    w.bits(3, 3);
    let mut i = 0;
    while i < data.len() {
        let mut matched = 0;
        for distance in [1usize, 4] {
            if i < distance {
                continue;
            }
            let mut n = 0;
            while n < (data.len() - i).min(258) && data[i + n] == data[i + n - distance] {
                n += 1;
            }
            if n >= distance.max(3) {
                let l = LEN_BASE.partition_point(|&b| usize::from(b) <= n) - 1;
                w.symbol(257 + l as u16);
                w.bits(n as u16 - LEN_BASE[l], LEN_EXTRA[l]);
                w.bits(((distance - 1) as u16).reverse_bits() >> 11, 5);
                matched = n;
                break;
            }
        }
        if matched == 0 {
            w.symbol(data[i].into());
            i += 1;
        } else {
            i += matched;
        }
    }
    w.symbol(256);
    if w.bits != 0 {
        w.bytes.push(w.pending as u8);
    }
    w.bytes
}

type Code = (u16, u8); // reversed canonical code and bit length

fn codes(lengths: &[u8]) -> Vec<Code> {
    let mut count = [0u16; 16];
    for &len in lengths {
        if len != 0 {
            count[len as usize] += 1;
        }
    }
    let mut next = [0u16; 16];
    for i in 1..16 {
        next[i] = (next[i - 1] + count[i - 1]) << 1;
    }
    lengths
        .iter()
        .map(|&n| {
            if n == 0 {
                return (0, 0);
            }
            let code = &mut next[n as usize];
            let bits = code.reverse_bits() >> (16 - n);
            *code += 1;
            (bits, n)
        })
        .collect()
}

fn tree(hist: &[u32], max_bits: usize) -> Vec<Code> {
    let mut heap = vec![0]; // 1-based min heap, ties resolved by subtree depth
    let mut weight: Vec<_> = hist.iter().map(|&f| (f, 0u16)).collect();
    heap.extend((0..hist.len()).filter(|&i| hist[i] != 0));
    let mut max_sym = heap.last().copied().unwrap_or(0);
    while heap.len() < 3 {
        let sym = if heap.len() == 1 {
            0
        } else if max_sym < 2 {
            max_sym + 1
        } else {
            0
        };
        max_sym = max_sym.max(sym);
        heap.push(sym);
        weight[sym].0 = 1;
    }
    fn sift(heap: &mut [usize], mut i: usize, weight: &[(u32, u16)]) {
        let v = heap[i];
        while i * 2 < heap.len() {
            let mut j = i * 2;
            if j + 1 < heap.len() && weight[heap[j + 1]] <= weight[heap[j]] {
                j += 1;
            }
            if weight[v] <= weight[heap[j]] {
                break;
            }
            heap[i] = heap[j];
            i = j;
        }
        heap[i] = v;
    }
    for i in (1..heap.len().div_ceil(2)).rev() {
        sift(&mut heap, i, &weight);
    }
    let mut parent = vec![0; 2 * hist.len()];
    let mut order = Vec::new();
    while heap.len() > 2 {
        let a = heap.swap_remove(1);
        sift(&mut heap, 1, &weight);
        let b = heap[1];
        let n = weight.len();
        parent[a] = n;
        parent[b] = n;
        weight.push((weight[a].0 + weight[b].0, weight[a].1.max(weight[b].1) + 1));
        order.extend([a, b]);
        heap[1] = n;
        sift(&mut heap, 1, &weight);
    }
    let mut lens = vec![0; weight.len()];
    let mut overflow = 0i32;
    let mut counts = [0usize; 16];
    for &n in order.iter().rev() {
        let bits = lens[parent[n]] as usize + 1;
        if bits > max_bits {
            overflow += 1;
        }
        lens[n] = bits.min(max_bits) as u8;
        if n <= max_sym {
            counts[lens[n] as usize] += 1;
        }
    }
    if overflow > 0 {
        while overflow > 0 {
            let b = (1..max_bits).rev().find(|&b| counts[b] > 0).unwrap();
            counts[b] -= 1;
            counts[b + 1] += 2;
            counts[max_bits] -= 1;
            overflow -= 2;
        }
        let mut leaves = order.into_iter().filter(|&n| n <= max_sym);
        for b in (1..=max_bits).rev() {
            for _ in 0..counts[b] {
                lens[leaves.next().unwrap()] = b as u8;
            }
        }
    }
    codes(&lens[..=max_sym])
}

fn length_runs(tree: &[Code], runs: &mut Vec<(usize, Code)>) {
    let mut i = 0;
    let mut prev = 255;
    while i < tree.len() {
        let len = tree[i].1;
        let max = if len == 0 {
            138
        } else if len == prev {
            6
        } else {
            7
        };
        let count = tree[i..]
            .iter()
            .take(max)
            .take_while(|c| c.1 == len)
            .count();
        i += count;
        match (len, count) {
            (_, 1..=2) => runs.extend(std::iter::repeat_n((len as usize, (0, 0)), count)),
            (0, 3..=10) => runs.push((17, ((count - 3) as u16, 3))),
            (0, _) => runs.push((18, ((count - 11) as u16, 7))),
            (_, 3) if prev != len => runs.extend(std::iter::repeat_n((len as usize, (0, 0)), 3)),
            _ => {
                let first = usize::from(len != prev);
                if first == 1 {
                    runs.push((len as usize, (0, 0)));
                }
                runs.push((16, ((count - first - 3) as u16, 2)));
            }
        }
        prev = len;
    }
}

#[derive(Clone, Copy)]
struct Token {
    lit: usize,
    dist: usize,
    len_bits: Code,
    dist_bits: Code,
}
impl Token {
    fn literal(lit: usize) -> Self {
        Self {
            lit,
            dist: 0,
            len_bits: (0, 0),
            dist_bits: (0, 0),
        }
    }
    fn matched(len: usize, dist: usize) -> Self {
        let l = LEN_BASE.partition_point(|&v| v <= len as u16) - 1;
        let d = DIST_BASE.partition_point(|&v| v <= dist as u16) - 1;
        Self {
            lit: l + 257,
            dist: d,
            len_bits: (len as u16 - LEN_BASE[l], LEN_EXTRA[l]),
            dist_bits: (dist as u16 - DIST_BASE[d], DIST_EXTRA[d]),
        }
    }
}

const CL_ORDER: [usize; 19] = [
    16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
];

fn block(w: &mut DeflateWriter, tokens: &[Token], raw: Option<&[u8]>, last: bool) -> bool {
    let mut lh = [0; 286];
    let mut dh = [0; 30];
    lh[256] = 1;
    let mut extras = 0;
    for t in tokens {
        lh[t.lit] += 1;
        if t.lit > 256 {
            dh[t.dist] += 1;
            extras += usize::from(t.len_bits.1 + t.dist_bits.1);
        }
    }
    let lt = tree(&lh, 15);
    let dt = tree(&dh, 15);
    let mut runs = Vec::new();
    length_runs(&lt, &mut runs);
    length_runs(&dt, &mut runs);
    let mut ch = [0; 19];
    for &(s, _) in &runs {
        ch[s] += 1;
    }
    let ct = tree(&ch, 7);
    let n_cl = CL_ORDER
        .iter()
        .rposition(|&s| ct.get(s).is_some_and(|c| c.1 != 0))
        .map_or(4, |i| (i + 1).max(4));
    let cost = |hist: &[u32], tree: &[Code]| {
        hist.iter()
            .zip(tree)
            .map(|(f, c)| *f as usize * c.1 as usize)
            .sum::<usize>()
    };
    let dynamic = (3
        + extras
        + cost(&lh, &lt)
        + cost(&dh, &dt)
        + 14
        + 3 * n_cl
        + runs
            .iter()
            .map(|&(s, c)| usize::from(ct[s].1 + c.1))
            .sum::<usize>())
    .div_ceil(8);
    let fixed = (3
        + extras
        + lh.iter()
            .enumerate()
            .map(|(s, &f)| {
                f as usize
                    * match s {
                        0..=143 => 8,
                        144..=255 => 9,
                        256..=279 => 7,
                        _ => 8,
                    }
            })
            .sum::<usize>()
        + dh.iter().sum::<u32>() as usize * 5)
        .div_ceil(8);
    if let Some(raw) = raw
        && raw.len() <= 65535
        && raw.len() + 4 <= fixed.min(dynamic)
    {
        w.bits(last as u16, 3);
        w.bits(0, (8 - w.bits) % 8);
        let n = raw.len() as u16;
        w.bytes.extend(n.to_le_bytes());
        w.bytes.extend((!n).to_le_bytes());
        w.bytes.extend(raw);
        return true;
    }
    let dyn_tree = dynamic < fixed;
    w.bits(last as u16 + if dyn_tree { 4 } else { 2 }, 3);
    if dyn_tree {
        w.bits((lt.len() - 257) as u16, 5);
        w.bits((dt.len() - 1) as u16, 5);
        w.bits((n_cl - 4) as u16, 4);
        for &s in &CL_ORDER[..n_cl] {
            w.bits(ct.get(s).map_or(0, |c| c.1 as u16), 3);
        }
        for (s, (b, n)) in runs {
            w.bits(ct[s].0, ct[s].1);
            w.bits(b, n);
        }
    }
    for t in tokens
        .iter()
        .copied()
        .chain(std::iter::once(Token::literal(256)))
    {
        if dyn_tree {
            w.bits(lt[t.lit].0, lt[t.lit].1);
        } else {
            w.symbol(t.lit as u16);
        }
        if t.lit > 256 {
            w.bits(t.len_bits.0, t.len_bits.1);
            let (b, n) = if dyn_tree {
                dt[t.dist]
            } else {
                ((t.dist as u16).reverse_bits() >> 11, 5)
            };
            w.bits(b, n);
            w.bits(t.dist_bits.0, t.dist_bits.1);
        }
    }
    false
}

/// Raw DEFLATE with the shell's legacy-hash match selection at levels 1–9.
/// History, tokens and pending output stay bounded independently of stream size.
pub struct Encoder {
    data: Vec<u8>,
    writer: DeflateWriter,
    heads: Vec<usize>,
    prev: Vec<usize>,
    tokens: Vec<Token>,
    config: (usize, usize, usize, usize),
    fast: bool,
    p: usize,
    start: Option<usize>,
    pending: bool,
    len: usize,
    distance: usize,
    available: usize,
    sent: usize,
    finished: bool,
}

impl Encoder {
    pub fn new(level: u8) -> Self {
        Self {
            data: Vec::with_capacity(65536),
            writer: DeflateWriter {
                bytes: Vec::new(),
                pending: 0,
                bits: 0,
            },
            heads: vec![0; 32768],
            prev: vec![0; 32768],
            tokens: Vec::with_capacity(16383),
            // Good match length, lazy match limit, early-stop length, hash chain limit.
            config: match level {
                1 => (4, 4, 8, 4),
                2 => (4, 5, 16, 8),
                3 => (4, 6, 32, 32),
                4 => (4, 4, 16, 16),
                5 => (8, 16, 32, 32),
                7 => (8, 32, 128, 256),
                8 => (32, 128, 258, 1024),
                9 => (32, 258, 258, 4096),
                _ => (8, 16, 128, 128),
            },
            fast: matches!(level, 1..=3),
            p: 0,
            start: Some(0),
            pending: false,
            len: 2,
            distance: 0,
            available: 0,
            sent: 0,
            finished: false,
        }
    }

    fn insert(&mut self, p: usize) -> usize {
        if p + 2 >= self.data.len() {
            return 0;
        }
        let h = ((usize::from(self.data[p]) << 10)
            ^ (usize::from(self.data[p + 1]) << 5)
            ^ usize::from(self.data[p + 2]))
            & 32767;
        let old = self.heads[h];
        self.heads[h] = p;
        self.prev[p & 32767] = old;
        old
    }

    fn insert_range(&mut self, start: usize, end: usize) {
        let end = end.min(self.data.len().saturating_sub(2));
        if start >= end {
            return;
        }
        // Consecutive positions share two input bytes. Carry their hash forward
        // while updating the same heads and ring links in the original order.
        let mut hash = (usize::from(self.data[start]) << 5) ^ usize::from(self.data[start + 1]);
        for (offset, &byte) in self.data[start + 2..end + 2].iter().enumerate() {
            hash = ((hash << 5) ^ usize::from(byte)) & 32767;
            let position = start + offset;
            self.prev[position & 32767] = self.heads[hash];
            self.heads[hash] = position;
        }
    }

    fn discard_output(&mut self) {
        self.writer.bytes.drain(..self.available);
        self.available = 0;
        self.sent = 0;
    }

    fn advance(&mut self, input: &[u8], final_chunk: bool) -> usize {
        let mut read = 0;
        let (good, lazy, nice, chain) = self.config;
        loop {
            if self.p > 65536 - 262 {
                // Rebase positions with the sliding window, including on wasm32.
                self.data.drain(..32768);
                self.p -= 32768;
                self.start = self.start.and_then(|start| start.checked_sub(32768));
                for p in self.heads.iter_mut().chain(&mut self.prev) {
                    *p = p.saturating_sub(32768);
                }
            }
            let count = (65536 - self.data.len()).min(input.len() - read);
            self.data.extend_from_slice(&input[read..read + count]);
            read += count;
            let lookahead = self.data.len() - self.p;
            let final_input = final_chunk && read == input.len();
            if lookahead < 262 && !final_input {
                // Match choices must not depend on the caller's chunk boundaries.
                return read;
            }
            if lookahead == 0 {
                if self.pending {
                    self.tokens
                        .push(Token::literal(self.data[self.p - 1] as usize));
                }
                block(
                    &mut self.writer,
                    &self.tokens,
                    self.start.map(|start| &self.data[start..]),
                    true,
                );
                if self.writer.bits > 0 {
                    self.writer.bytes.push(self.writer.pending as u8);
                }
                self.available = self.writer.bytes.len();
                self.finished = true;
                return read;
            }
            let mut candidate = self.insert(self.p);
            let old_len = self.len;
            let old_dist = self.distance;
            self.len = 2;
            if candidate > 0 && self.p - candidate <= 32506 && old_len < lazy {
                let max = lookahead.min(258);
                let limit = self.p.saturating_sub(32506);
                let mut best = old_len;
                for _ in 0..if old_len >= good { chain / 4 } else { chain } {
                    if best >= max {
                        break;
                    }
                    if self.data[self.p + best] == self.data[candidate + best]
                        && self.data[self.p..self.p + 2] == self.data[candidate..candidate + 2]
                    {
                        let mut n = 2;
                        while n < max && self.data[self.p + n] == self.data[candidate + n] {
                            n += 1;
                        }
                        if n > best {
                            best = n;
                            self.len = n;
                            self.distance = self.p - candidate;
                            if n >= nice {
                                break;
                            }
                        }
                    }
                    candidate = self.prev[candidate & 32767];
                    if candidate <= limit {
                        break;
                    }
                }
                if !self.fast && self.len == 3 && self.distance > 4096 {
                    self.len = 2;
                }
            }
            let end = if self.fast {
                if self.len >= 3 {
                    self.tokens.push(Token::matched(self.len, self.distance));
                    if self.len <= lazy && self.data.len() - (self.p + self.len) >= 3 {
                        self.insert_range(self.p + 1, self.p + self.len);
                    }
                    self.p += self.len;
                } else {
                    self.tokens.push(Token::literal(self.data[self.p] as usize));
                    self.p += 1;
                }
                self.len = 2;
                self.p
            } else if old_len >= 3 && self.len <= old_len {
                self.tokens.push(Token::matched(old_len, old_dist));
                self.insert_range(self.p + 1, self.p + old_len - 1);
                self.p += old_len - 1;
                self.pending = false;
                self.len = 2;
                self.p
            } else if self.pending {
                self.tokens
                    .push(Token::literal(self.data[self.p - 1] as usize));
                self.p += 1;
                self.p - 1
            } else {
                self.pending = true;
                self.p += 1;
                continue;
            };
            if self.tokens.len() == 16383 {
                let stored = block(
                    &mut self.writer,
                    &self.tokens,
                    self.start.map(|start| &self.data[start..end]),
                    false,
                );
                let flushed = if stored {
                    self.writer.bytes.len()
                } else {
                    // zlib retains up to 16 bits between compressed blocks.
                    // Drained compressed prefixes are always whole 16-bit words.
                    let bits = self.writer.bytes.len() * 8 + usize::from(self.writer.bits);
                    ((bits - 1) / 16) * 2
                };
                self.start = Some(end);
                self.tokens.clear();
                if lookahead >= 262 {
                    self.available = flushed;
                    return read;
                }
            }
        }
    }

    /// Retain unread input and call again when output fills. An empty final push
    /// finishes buffered input; subsequent pushes return `End` without consuming.
    pub fn push(&mut self, input: &[u8], output: &mut [u8], final_chunk: bool) -> crate::Step {
        use crate::{Status, Step};
        let mut read = 0;
        let mut written = 0;
        loop {
            let count = (self.available - self.sent).min(output.len() - written);
            output[written..written + count]
                .copy_from_slice(&self.writer.bytes[self.sent..self.sent + count]);
            written += count;
            self.sent += count;
            if self.sent < self.available {
                return Step {
                    read,
                    written,
                    status: Status::Output,
                };
            }
            self.discard_output();
            if self.finished {
                return Step {
                    read,
                    written,
                    status: Status::End,
                };
            }
            if written == output.len() && written != 0 {
                return Step {
                    read,
                    written,
                    status: Status::Output,
                };
            }
            let consumed = self.advance(&input[read..], final_chunk);
            read += consumed;
            if self.available == 0 && !self.finished {
                return Step {
                    read,
                    written,
                    status: Status::Input,
                };
            }
        }
    }
}

pub fn deflate(
    data: &[u8],
    level: u8,
    mut header: Vec<u8>,
    mut emit: impl FnMut(&[u8]),
) -> Vec<u8> {
    deflate_chunks(data, level, |block, last| {
        header.extend_from_slice(block);
        if !last {
            emit(block);
        }
    });
    header
}

/// Emit completed compressed chunks without retaining the output stream.
/// Chunk boundaries match `deflate`; the final callback is marked `true` and
/// includes the final byte even when the input is empty.
pub fn deflate_chunks(data: &[u8], level: u8, mut emit: impl FnMut(&[u8], bool)) {
    let mut encoder = Encoder::new(level);
    let mut read = 0;
    loop {
        read += encoder.advance(&data[read..], true);
        emit(&encoder.writer.bytes[..encoder.available], encoder.finished);
        if encoder.finished {
            return;
        }
        encoder.discard_output();
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn bulk_hash_insertion_preserves_chains_and_short_tail() {
        for size in [0, 1, 2, 3, 7, 258, 32770, 65536] {
            for start in [0, 1, 2, 255, 32767, 65530] {
                for count in [0, 1, 2, 3, 8, 258] {
                    let mut scalar = Encoder::new(6);
                    scalar.data = (0..size).map(|i| ((i * 71) ^ (i >> 5)) as u8).collect();
                    // Start with nonempty chains, including reused ring slots.
                    for at in 0..size.min(100) {
                        scalar.insert(at);
                    }
                    let mut bulk = Encoder::new(6);
                    bulk.data = scalar.data.clone();
                    bulk.heads.clone_from(&scalar.heads);
                    bulk.prev.clone_from(&scalar.prev);
                    for at in start..start + count {
                        scalar.insert(at);
                    }
                    bulk.insert_range(start, start + count);
                    assert_eq!(
                        bulk.heads, scalar.heads,
                        "heads: size={size} start={start} count={count}"
                    );
                    assert_eq!(
                        bulk.prev, scalar.prev,
                        "chains: size={size} start={start} count={count}"
                    );
                }
            }
        }
    }

    use super::*;

    #[test]
    fn streaming_storage_stays_bounded_across_window_slides() {
        let mut encoder = Encoder::new(6);
        let mut seed = 1u32;
        let mut input = [0; 4096];
        let mut output = [0; 257];
        let mut produced = 0;
        for chunk in 0..512 {
            for byte in &mut input {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                *byte = seed as u8;
            }
            let mut read = 0;
            loop {
                let step = encoder.push(&input[read..], &mut output, chunk == 511);
                read += step.read;
                produced += step.written;
                let retained = encoder.data.capacity()
                    + encoder.writer.bytes.capacity()
                    + encoder.tokens.capacity() * std::mem::size_of::<Token>()
                    + (encoder.heads.capacity() + encoder.prev.capacity())
                        * std::mem::size_of::<usize>();
                assert!(retained < 2 * 1024 * 1024, "retained {retained} bytes");
                assert!(encoder.p < 65536);
                if step.status != crate::Status::Output {
                    assert_eq!(read, input.len());
                    assert_eq!(
                        step.status,
                        if chunk == 511 {
                            crate::Status::End
                        } else {
                            crate::Status::Input
                        }
                    );
                    break;
                }
            }
        }
        // Incompressible input must leave the encoder instead of accumulating.
        assert!(produced > 2 * 1024 * 1024);
    }
}
