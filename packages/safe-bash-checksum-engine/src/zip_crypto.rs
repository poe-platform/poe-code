use crate::crc32;

pub struct ZipCrypto {
    keys: [u32; 3],
}

impl ZipCrypto {
    pub fn new(password: &[u8]) -> Self {
        let mut cipher = Self {
            keys: [0x12345678, 0x23456789, 0x34567890],
        };
        cipher.update_key(password);
        cipher
    }

    fn update(&mut self, byte: u8) {
        self.keys[0] = !crc32(&[byte], !self.keys[0]);
        self.keys[1] = self.keys[1]
            .wrapping_add(self.keys[0] & 255)
            .wrapping_mul(134775813)
            .wrapping_add(1);
        self.keys[2] = !crc32(&[(self.keys[1] >> 24) as u8], !self.keys[2]);
    }

    pub fn update_key(&mut self, password: &[u8]) {
        for &byte in password {
            self.update(byte);
        }
    }

    pub fn transform(&mut self, bytes: &mut [u8], decode: bool) {
        for byte in bytes {
            let input = *byte;
            let temporary = (self.keys[2] & 65535) | 2;
            *byte ^= (temporary.wrapping_mul(temporary ^ 1) >> 8) as u8;
            self.update(if decode { *byte } else { input });
        }
    }
}

impl Drop for ZipCrypto {
    fn drop(&mut self) {
        for key in &mut self.keys {
            unsafe { std::ptr::write_volatile(key, 0) };
        }
    }
}
