// RIPEMD schedules and round constants from the algorithm specification:
// https://homes.esat.kuleuven.be/~bosselae/ripemd160.html
const LEFT_WORDS: [usize; 80] = [
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 7, 4, 13, 1, 10, 6, 15, 3, 12, 0, 9, 5,
    2, 14, 11, 8, 3, 10, 14, 4, 9, 15, 8, 1, 2, 7, 0, 6, 13, 11, 5, 12, 1, 9, 11, 10, 0, 8, 12, 4,
    13, 3, 7, 15, 14, 5, 6, 2, 4, 0, 5, 9, 7, 12, 2, 10, 14, 1, 3, 8, 11, 6, 15, 13,
];
const RIGHT_WORDS: [usize; 80] = [
    5, 14, 7, 0, 9, 2, 11, 4, 13, 6, 15, 8, 1, 10, 3, 12, 6, 11, 3, 7, 0, 13, 5, 10, 14, 15, 8, 12,
    4, 9, 1, 2, 15, 5, 1, 3, 7, 14, 6, 9, 11, 8, 12, 2, 10, 0, 4, 13, 8, 6, 4, 1, 3, 11, 15, 0, 5,
    12, 2, 13, 9, 7, 10, 14, 12, 15, 10, 4, 1, 5, 8, 7, 6, 2, 13, 14, 0, 3, 9, 11,
];
const LEFT_SHIFTS: [u32; 80] = [
    11, 14, 15, 12, 5, 8, 7, 9, 11, 13, 14, 15, 6, 7, 9, 8, 7, 6, 8, 13, 11, 9, 7, 15, 7, 12, 15,
    9, 11, 7, 13, 12, 11, 13, 6, 7, 14, 9, 13, 15, 14, 8, 13, 6, 5, 12, 7, 5, 11, 12, 14, 15, 14,
    15, 9, 8, 9, 14, 5, 6, 8, 6, 5, 12, 9, 15, 5, 11, 6, 8, 13, 12, 5, 12, 13, 14, 11, 8, 5, 6,
];
const RIGHT_SHIFTS: [u32; 80] = [
    8, 9, 9, 11, 13, 15, 15, 5, 7, 7, 8, 11, 14, 14, 12, 6, 9, 13, 15, 7, 12, 8, 9, 11, 7, 7, 12,
    7, 6, 15, 13, 11, 9, 7, 15, 11, 8, 6, 6, 14, 12, 13, 5, 14, 13, 13, 7, 5, 15, 5, 8, 11, 14, 14,
    6, 14, 6, 9, 12, 9, 12, 5, 15, 8, 8, 5, 12, 9, 12, 5, 14, 6, 8, 13, 6, 5, 15, 13, 11, 11,
];
const LEFT_CONSTANTS: [u32; 5] = [0, 0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xa953fd4e];
const RIGHT_CONSTANTS: [u32; 5] = [0x50a28be6, 0x5c4dd124, 0x6d703ef3, 0x7a6d76e9, 0];

fn mix(round: usize, x: u32, y: u32, z: u32) -> u32 {
    match round {
        0 => x ^ y ^ z,
        1 => (x & y) | (!x & z),
        2 => (x | !y) ^ z,
        3 => (x & z) | (y & !z),
        _ => x ^ (y | !z),
    }
}

#[derive(Clone)]
pub(crate) struct Ripemd {
    pub state: [u32; 10],
    words: usize,
}

impl Ripemd {
    pub fn new(words: usize) -> Self {
        let mut state = [0; 10];
        state[..4].copy_from_slice(&super::MD5);
        let lanes = if words == 5 || words == 10 { 5 } else { 4 };
        if lanes == 5 {
            state[4] = 0xc3d2e1f0;
        }
        if words > 5 {
            state[lanes..lanes + 4]
                .copy_from_slice(&[0x76543210, 0xfedcba98, 0x89abcdef, 0x01234567]);
            if lanes == 5 {
                state[9] = 0x3c2d1e0f;
            }
        }
        Self { state, words }
    }

    pub fn compress(&mut self, block: &[u8]) {
        let wide = self.words == 5 || self.words == 10;
        let rounds = if wide { 5 } else { 4 };
        let extended = self.words > 5;
        let mut words = [0; 16];
        for (word, bytes) in words.iter_mut().zip(block.as_chunks::<4>().0) {
            *word = u32::from_le_bytes(*bytes);
        }
        let mut left = [0; 5];
        left[..rounds].copy_from_slice(&self.state[..rounds]);
        let mut right = left;
        if extended {
            right[..rounds].copy_from_slice(&self.state[rounds..self.words]);
        }
        for round in 0..rounds {
            for i in round * 16..(round + 1) * 16 {
                for (lane, function, word, constant, shift) in [
                    (
                        &mut left,
                        round,
                        LEFT_WORDS[i],
                        LEFT_CONSTANTS[round],
                        LEFT_SHIFTS[i],
                    ),
                    (
                        &mut right,
                        rounds - 1 - round,
                        RIGHT_WORDS[i],
                        if round == rounds - 1 {
                            0
                        } else {
                            RIGHT_CONSTANTS[round]
                        },
                        RIGHT_SHIFTS[i],
                    ),
                ] {
                    let sum = lane[0]
                        .wrapping_add(mix(function, lane[1], lane[2], lane[3]))
                        .wrapping_add(words[word])
                        .wrapping_add(constant)
                        .rotate_left(shift);
                    *lane = if wide {
                        [
                            lane[4],
                            sum.wrapping_add(lane[4]),
                            lane[1],
                            lane[2].rotate_left(10),
                            lane[3],
                        ]
                    } else {
                        [lane[3], sum, lane[1], lane[2], 0]
                    };
                }
            }
            if extended {
                let swap = if wide { [1, 3, 0, 2, 4][round] } else { round };
                std::mem::swap(&mut left[swap], &mut right[swap]);
            }
        }
        if extended {
            for i in 0..rounds {
                self.state[i] = self.state[i].wrapping_add(left[i]);
                self.state[i + rounds] = self.state[i + rounds].wrapping_add(right[i]);
            }
        } else {
            let old = self.state;
            for i in 0..rounds {
                self.state[i] = old[(i + 1) % rounds]
                    .wrapping_add(left[(i + 2) % rounds])
                    .wrapping_add(right[(i + 3) % rounds]);
            }
        }
    }
}
