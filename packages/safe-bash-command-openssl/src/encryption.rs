use cipher::{
    BlockDecrypt, BlockEncrypt, BlockSizeUser, KeyInit, KeyIvInit, StreamCipherCore,
    StreamCipherSeekCore,
};
use safe_bash_checksum_engine::Aes;

trait Block {
    fn size(&self) -> usize;
    fn encrypt(&self, bytes: &mut [u8]);
    fn decrypt(&self, bytes: &mut [u8]);
}

impl<T: BlockEncrypt + BlockDecrypt> Block for T {
    fn size(&self) -> usize {
        <T as BlockSizeUser>::block_size()
    }
    fn encrypt(&self, bytes: &mut [u8]) {
        self.encrypt_block(bytes.into());
    }
    fn decrypt(&self, bytes: &mut [u8]) {
        self.decrypt_block(bytes.into());
    }
}

struct SharedAes(Aes);
impl Block for SharedAes {
    fn size(&self) -> usize {
        16
    }
    fn encrypt(&self, bytes: &mut [u8]) {
        bytes.copy_from_slice(&self.0.encrypt_block((&*bytes).try_into().unwrap()));
    }
    fn decrypt(&self, bytes: &mut [u8]) {
        bytes.copy_from_slice(&self.0.decrypt_block((&*bytes).try_into().unwrap()));
    }
}

enum Engine {
    Block(Box<dyn Block>),
    ChaCha([u8; 32]),
}

pub struct Cipher {
    engine: Engine,
    mode: String,
    iv: [u8; 16],
    stream: [u8; 64],
    position: usize,
    decrypt: bool,
}

impl Cipher {
    pub fn new(name: &str, key: &[u8], iv: &[u8], decrypt: bool) -> Result<Self, String> {
        let (engine, mode) = if name == "chacha20" {
            if key.len() != 32 || iv.len() != 16 {
                return Err("invalid ChaCha20 key or IV".into());
            }
            (Engine::ChaCha(key.try_into().unwrap()), "stream")
        } else {
            let (family, mode) = name.rsplit_once('-').ok_or("invalid cipher")?;
            let block: Box<dyn Block> = match family {
                "aes-128" | "aes-192" | "aes-256" => {
                    Box::new(SharedAes(Aes::new(key).ok_or("invalid AES key")?))
                }
                "aria-128" => {
                    Box::new(aria::Aria128::new_from_slice(key).map_err(|e| e.to_string())?)
                }
                "aria-192" => {
                    Box::new(aria::Aria192::new_from_slice(key).map_err(|e| e.to_string())?)
                }
                "aria-256" => {
                    Box::new(aria::Aria256::new_from_slice(key).map_err(|e| e.to_string())?)
                }
                "camellia-128" => {
                    Box::new(camellia::Camellia128::new_from_slice(key).map_err(|e| e.to_string())?)
                }
                "camellia-192" => {
                    Box::new(camellia::Camellia192::new_from_slice(key).map_err(|e| e.to_string())?)
                }
                "camellia-256" => {
                    Box::new(camellia::Camellia256::new_from_slice(key).map_err(|e| e.to_string())?)
                }
                "des-ede" => {
                    Box::new(des::TdesEde2::new_from_slice(key).map_err(|e| e.to_string())?)
                }
                "des-ede3" => {
                    Box::new(des::TdesEde3::new_from_slice(key).map_err(|e| e.to_string())?)
                }
                "sm4" => Box::new(sm4::Sm4::new_from_slice(key).map_err(|e| e.to_string())?),
                _ => return Err("unsupported cipher".into()),
            };
            if !["cbc", "ecb", "ctr", "cfb", "cfb1", "cfb8", "ofb"].contains(&mode) {
                return Err("unsupported cipher mode".into());
            }
            if iv.len() != if mode == "ecb" { 0 } else { block.size() } {
                return Err("invalid cipher IV".into());
            }
            (Engine::Block(block), mode)
        };
        let mut state = Self {
            engine,
            mode: mode.into(),
            iv: [0; 16],
            stream: [0; 64],
            position: 0,
            decrypt,
        };
        state.iv[..iv.len()].copy_from_slice(iv);
        Ok(state)
    }

    pub fn transform(&mut self, bytes: &mut [u8]) -> Result<(), String> {
        let Engine::Block(block) = &self.engine else {
            if let Engine::ChaCha(key) = &self.engine {
                for byte in bytes {
                    if self.position == 0 {
                        // The high counter word occupies the first IETF nonce word.
                        let mut core =
                            chacha20::ChaChaCore::<cipher::consts::U10>::new(key.into(), (&self.iv[4..]).into());
                        core.set_block_pos(u32::from_le_bytes(self.iv[..4].try_into().unwrap()));
                        core.write_keystream_block((&mut self.stream).into());
                        for counter in &mut self.iv[..8] {
                            *counter = counter.wrapping_add(1);
                            if *counter != 0 {
                                break;
                            }
                        }
                    }
                    *byte ^= self.stream[self.position];
                    self.position = (self.position + 1) % 64;
                }
            }
            return Ok(());
        };
        let size = block.size();
        if self.mode == "cbc" || self.mode == "ecb" {
            if !bytes.len().is_multiple_of(size) {
                return Err("wrong final block length".into());
            }
            for chunk in bytes.chunks_mut(size) {
                if self.decrypt {
                    let mut next = [0; 16];
                    next[..size].copy_from_slice(chunk);
                    block.decrypt(chunk);
                    if self.mode == "cbc" {
                        for (byte, iv) in chunk.iter_mut().zip(self.iv) {
                            *byte ^= iv;
                        }
                        self.iv = next;
                    }
                } else {
                    if self.mode == "cbc" {
                        for (byte, iv) in chunk.iter_mut().zip(self.iv) {
                            *byte ^= iv;
                        }
                    }
                    block.encrypt(chunk);
                    self.iv[..size].copy_from_slice(chunk);
                }
            }
        } else {
            for byte in bytes {
                if self.mode == "cfb1" || self.mode == "cfb8" {
                    let original = *byte;
                    let bits = if self.mode == "cfb1" { 1 } else { 8 };
                    for shift in (0..8).step_by(bits).rev() {
                        self.stream[..16].copy_from_slice(&self.iv);
                        block.encrypt(&mut self.stream[..size]);
                        if bits == 1 {
                            let input = (original >> shift) & 1;
                            let output = input ^ (self.stream[0] >> 7);
                            *byte = (*byte & !(1 << shift)) | (output << shift);
                            for i in 0..size - 1 {
                                self.iv[i] = (self.iv[i] << 1) | (self.iv[i + 1] >> 7);
                            }
                            self.iv[size - 1] = (self.iv[size - 1] << 1)
                                | if self.decrypt { input } else { output };
                        } else {
                            *byte ^= self.stream[0];
                            self.iv.copy_within(1..size, 0);
                            self.iv[size - 1] = if self.decrypt { original } else { *byte };
                        }
                    }
                    continue;
                }
                if self.position == 0 {
                    self.stream[..16].copy_from_slice(&self.iv);
                    block.encrypt(&mut self.stream[..size]);
                    if self.mode == "ctr" {
                        for counter in self.iv[..size].iter_mut().rev() {
                            *counter = counter.wrapping_add(1);
                            if *counter != 0 {
                                break;
                            }
                        }
                    } else if self.mode == "ofb" {
                        self.iv.copy_from_slice(&self.stream[..16]);
                    }
                }
                let original = *byte;
                *byte ^= self.stream[self.position];
                if self.mode == "cfb" {
                    self.iv[self.position] = if self.decrypt { original } else { *byte };
                }
                self.position = (self.position + 1) % size;
            }
        }
        Ok(())
    }
}

impl Drop for Cipher {
    fn drop(&mut self) {
        if let Engine::ChaCha(key) = &mut self.engine {
            for byte in key {
                unsafe { std::ptr::write_volatile(byte, 0) };
            }
        }
        for byte in self.iv.iter_mut().chain(self.stream.iter_mut()) {
            unsafe { std::ptr::write_volatile(byte, 0) };
        }
    }
}
