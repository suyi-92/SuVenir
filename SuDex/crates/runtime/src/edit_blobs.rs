use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

pub const MAX_EDIT_BLOB_BYTES: usize = 4 * 1024 * 1024;
pub const EMPTY_SHA256: &str = "0000000000000000000000000000000000000000000000000000000000000000";

enum EditBlobBackend {
    Disk(PathBuf),
    Memory(Mutex<HashMap<String, Vec<u8>>>),
}

pub struct EditBlobStore {
    backend: EditBlobBackend,
    tmp_seq: AtomicU64,
}

impl EditBlobStore {
    pub fn disk(dir: PathBuf) -> Self {
        Self {
            backend: EditBlobBackend::Disk(dir),
            tmp_seq: AtomicU64::new(1),
        }
    }

    pub fn memory() -> Self {
        Self {
            backend: EditBlobBackend::Memory(Mutex::new(HashMap::new())),
            tmp_seq: AtomicU64::new(1),
        }
    }

    pub fn put_bytes(&self, bytes: &[u8]) -> Result<String, String> {
        if bytes.is_empty() {
            return Ok(EMPTY_SHA256.to_string());
        }
        if bytes.len() > MAX_EDIT_BLOB_BYTES {
            return Err(format!(
                "编辑快照体积超出 4 MiB 上限 ({} bytes)",
                bytes.len()
            ));
        }
        let sha = sha256_hex(bytes);
        match &self.backend {
            EditBlobBackend::Disk(dir) => {
                std::fs::create_dir_all(dir)
                    .map_err(|e| format!("创建编辑快照目录失败：{e}"))?;
                let final_path = dir.join(format!("{sha}.blob"));
                if final_path.is_file() {
                    return Ok(sha);
                }
                let tmp_path = dir.join(format!(
                    ".blob-{}-{}.tmp",
                    std::process::id(),
                    self.tmp_seq.fetch_add(1, Ordering::Relaxed)
                ));
                std::fs::write(&tmp_path, bytes)
                    .map_err(|e| format!("写入编辑快照临时文件失败：{e}"))?;
                if let Err(err) = std::fs::rename(&tmp_path, &final_path) {
                    if !final_path.is_file() {
                        let _ = std::fs::remove_file(&tmp_path);
                        return Err(format!("落盘编辑快照失败：{err}"));
                    }
                    let _ = std::fs::remove_file(&tmp_path);
                }
                Ok(sha)
            }
            EditBlobBackend::Memory(map_lock) => {
                if let Ok(mut guard) = map_lock.lock() {
                    guard.entry(sha.clone()).or_insert_with(|| bytes.to_vec());
                }
                Ok(sha)
            }
        }
    }

    pub fn has_blob(&self, sha256: &str) -> bool {
        let clean = sha256.trim().to_ascii_lowercase();
        if clean == EMPTY_SHA256 {
            return true;
        }
        if !is_valid_sha256_hex(&clean) {
            return false;
        }
        match &self.backend {
            EditBlobBackend::Disk(dir) => dir.join(format!("{clean}.blob")).is_file(),
            EditBlobBackend::Memory(map_lock) => map_lock
                .lock()
                .map(|g| g.contains_key(&clean))
                .unwrap_or(false),
        }
    }

    pub fn get_bytes(&self, sha256: &str) -> Option<Vec<u8>> {
        let clean = sha256.trim().to_ascii_lowercase();
        if clean == EMPTY_SHA256 {
            return Some(Vec::new());
        }
        if !is_valid_sha256_hex(&clean) {
            return None;
        }
        match &self.backend {
            EditBlobBackend::Disk(dir) => std::fs::read(dir.join(format!("{clean}.blob"))).ok(),
            EditBlobBackend::Memory(map_lock) => {
                map_lock.lock().ok().and_then(|g| g.get(&clean).cloned())
            }
        }
    }
}

fn is_valid_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    digest.iter().map(|b| format!("{b:02x}")).collect()
}
