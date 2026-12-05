pub struct Rc4 {
    pub s: [u8; 256],
    pub x: u8,
    pub y: u8,
}

impl Rc4 {
    pub fn new(key: &[u8]) -> Self {
        let mut cipher = Self {
            s: std::array::from_fn(|i| i as u8),
            x: 0,
            y: 0,
        };
        let mut j = 0u8;
        for i in 0..256 {
            // Retain the legacy readers' empty-key behavior (JS NaN & 255).
            j = if key.is_empty() {
                0
            } else {
                j.wrapping_add(cipher.s[i]).wrapping_add(key[i % key.len()])
            };
            cipher.s.swap(i, j as usize);
        }
        cipher
    }

    pub fn transform(&mut self, bytes: &mut [u8]) {
        for byte in bytes {
            self.x = self.x.wrapping_add(1);
            self.y = self.y.wrapping_add(self.s[self.x as usize]);
            self.s.swap(self.x as usize, self.y as usize);
            *byte ^= self.s[self.s[self.x as usize].wrapping_add(self.s[self.y as usize]) as usize];
        }
    }
}

impl Drop for Rc4 {
    fn drop(&mut self) {
        for byte in self.s.iter_mut().chain([&mut self.x, &mut self.y]) {
            unsafe { std::ptr::write_volatile(byte, 0) };
        }
    }
}
