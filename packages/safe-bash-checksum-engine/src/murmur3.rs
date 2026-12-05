#[derive(Clone)]
pub(crate) struct Murmur3(pub [u64; 2]);

fn first(value: u64) -> u64 {
    value
        .wrapping_mul(0x87c37b91114253d5)
        .rotate_left(31)
        .wrapping_mul(0x4cf5ad432745937f)
}

fn second(value: u64) -> u64 {
    value
        .wrapping_mul(0x4cf5ad432745937f)
        .rotate_left(33)
        .wrapping_mul(0x87c37b91114253d5)
}

fn avalanche(mut value: u64) -> u64 {
    value = (value ^ (value >> 33)).wrapping_mul(0xff51afd7ed558ccd);
    value = (value ^ (value >> 33)).wrapping_mul(0xc4ceb9fe1a85ec53);
    value ^ (value >> 33)
}

impl Murmur3 {
    pub fn compress(&mut self, block: &[u8]) {
        self.0[0] ^= first(u64::from_le_bytes(block[..8].try_into().unwrap()));
        self.0[0] = self.0[0]
            .rotate_left(27)
            .wrapping_add(self.0[1])
            .wrapping_mul(5)
            .wrapping_add(0x52dce729);
        self.0[1] ^= second(u64::from_le_bytes(block[8..16].try_into().unwrap()));
        self.0[1] = self.0[1]
            .rotate_left(31)
            .wrapping_add(self.0[0])
            .wrapping_mul(5)
            .wrapping_add(0x38495ab5);
    }

    pub fn finish(&mut self, tail: &[u8], length: u64) {
        let mut block = [0; 16];
        if tail.len() == 16 {
            self.compress(tail);
        } else {
            block[..tail.len()].copy_from_slice(tail);
        }
        self.0[0] ^= first(u64::from_le_bytes(block[..8].try_into().unwrap())) ^ length;
        self.0[1] ^= second(u64::from_le_bytes(block[8..].try_into().unwrap())) ^ length;
        self.0[0] = self.0[0].wrapping_add(self.0[1]);
        self.0[1] = self.0[1].wrapping_add(self.0[0]);
        self.0 = self.0.map(avalanche);
        self.0[0] = self.0[0].wrapping_add(self.0[1]);
        self.0[1] = self.0[1].wrapping_add(self.0[0]);
    }
}
