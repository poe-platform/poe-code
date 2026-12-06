pub(crate) struct WideScanner {
    total: usize,
    character: bool,
    take: usize,
    offset: usize,
    first_high: Option<usize>,
    pub end: usize,
    pub characters: usize,
}

impl WideScanner {
    pub fn new(total: usize, character: bool, precision: Option<usize>) -> Self {
        let take = if character {
            precision.unwrap_or(1).min(1)
        } else {
            precision.unwrap_or(total)
        };
        Self {
            total,
            character,
            take,
            offset: 0,
            first_high: None,
            end: 0,
            characters: if character && total == 0 { take } else { 0 },
        }
    }

    // Supply six lookahead bytes after each 1024-byte work piece. Zero means
    // conversion is complete; otherwise advance by the consumed byte count.
    pub fn push(&mut self, bytes: &[u8]) -> usize {
        let mut used = 0;
        while used < bytes.len() && used < 1024 {
            if bytes[used] >= 128 && self.first_high.is_none() {
                self.first_high = Some(self.offset);
            }
            let Some((size, _)) = crate::multibyte::decode(&bytes[used..]) else {
                // Bash retries the whole operand as signed bytes. A selected
                // high byte cannot be re-encoded, even if its earlier unit was valid.
                self.characters = self.total.min(self.take);
                self.end = if self.first_high.unwrap_or(self.total) >= self.characters {
                    self.characters
                } else {
                    0
                };
                return 0;
            };
            used += size;
            self.offset += size;
            if self.characters < self.take {
                self.characters += 1;
                self.end = self.offset;
            }
            if self.character || self.offset == self.total {
                return 0;
            }
        }
        used
    }
}

// An empty character operand has end=0, characters=1 and emits a NUL byte.
pub fn wide(bytes: &[u8], character: bool, precision: Option<usize>) -> (usize, usize) {
    let mut scanner = WideScanner::new(bytes.len(), character, precision);
    let mut offset = 0;
    loop {
        let used = scanner.push(&bytes[offset..]);
        if used == 0 {
            return (scanner.end, scanner.characters);
        }
        offset += used;
    }
}
