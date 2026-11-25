use base64::Engine as _;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use sudex_protocol::{ImageAttachmentInput, ImageAttachmentMeta};

pub const MAX_ATTACHMENTS_PER_TURN: usize = 4;
pub const MAX_IMAGE_ATTACHMENT_BYTES: usize = 4 * 1024 * 1024;
const MAX_BASE64_INPUT_BYTES: usize = 6 * 1024 * 1024;
static ATTACHMENT_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

pub fn detect_image_mime_from_magic(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 8 && &bytes[..8] == b"\x89PNG\r\n\x1a\n" {
        return Some("image/png");
    }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some("image/jpeg");
    }
    if bytes.len() >= 6 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    None
}

pub fn mime_to_ext(mime: &str) -> Option<&'static str> {
    match mime {
        "image/png" => Some("png"),
        "image/jpeg" => Some("jpg"),
        "image/webp" => Some("webp"),
        "image/gif" => Some("gif"),
        _ => None,
    }
}

pub fn validate_and_encode_image_bytes(
    name: String,
    bytes: &[u8],
) -> Result<ImageAttachmentInput, String> {
    if bytes.is_empty() {
        return Err(format!("图片文件「{name}」内容为空"));
    }
    if bytes.len() > MAX_IMAGE_ATTACHMENT_BYTES {
        return Err(format!(
            "图片「{name}」体积超过 4 MiB 安全上限（当前 {:.2} MiB）",
            bytes.len() as f64 / (1024.0 * 1024.0)
        ));
    }
    let Some(mime) = detect_image_mime_from_magic(bytes) else {
        return Err(format!(
            "图片「{name}」文件头格式不受支持，仅允许 PNG / JPEG / WebP / GIF"
        ));
    };
    let clean_name = sanitize_attachment_name(&name, mime);
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(ImageAttachmentInput {
        name: clean_name,
        mime_type: mime.to_string(),
        base64_data: encoded,
    })
}

pub fn validate_and_decode_image_input(
    input: &ImageAttachmentInput,
) -> Result<(String, &'static str, Vec<u8>), String> {
    let declared_mime = input.mime_type.trim().to_ascii_lowercase();
    let allowed_mime: &'static str = match declared_mime.as_str() {
        "image/png" => "image/png",
        "image/jpeg" => "image/jpeg",
        "image/webp" => "image/webp",
        "image/gif" => "image/gif",
        other => {
            return Err(format!(
                "不支持的图片类型「{other}」，仅允许 image/png、image/jpeg、image/webp、image/gif"
            ));
        }
    };

    let raw_b64 = input.base64_data.trim();
    let stripped_b64 = if let Some(rest) = raw_b64.strip_prefix("data:") {
        let Some((header, body)) = rest.split_once(";base64,") else {
            return Err("图片数据 URI 格式无效".into());
        };
        if header.trim().to_ascii_lowercase() != allowed_mime {
            return Err("图片数据 URI 中的 MIME 类型与声明不一致".into());
        }
        body.trim()
    } else {
        raw_b64
    };

    if stripped_b64.is_empty() {
        return Err("图片附件数据不能为空".into());
    }
    if stripped_b64.len() > MAX_BASE64_INPUT_BYTES {
        return Err("单张图片附件体积超过 4 MiB 安全上限".into());
    }

    let cleaned: String = stripped_b64
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(cleaned.as_bytes())
        .map_err(|_| "图片 Base64 数据解码失败".to_string())?;

    if bytes.is_empty() {
        return Err("图片附件解码后为空".into());
    }
    if bytes.len() > MAX_IMAGE_ATTACHMENT_BYTES {
        return Err(format!(
            "单张图片附件体积超过 4 MiB 安全上限（当前 {:.2} MiB）",
            bytes.len() as f64 / (1024.0 * 1024.0)
        ));
    }

    let Some(magic_mime) = detect_image_mime_from_magic(&bytes) else {
        return Err("安全拦截：图片文件头魔数无效，仅允许真实 PNG / JPEG / WebP / GIF 图片".into());
    };
    if magic_mime != allowed_mime {
        return Err(format!(
            "安全拦截：图片真实格式（{magic_mime}）与声明类型（{allowed_mime}）不一致"
        ));
    }

    let clean_name = sanitize_attachment_name(&input.name, allowed_mime);
    Ok((clean_name, allowed_mime, bytes))
}

fn sanitize_attachment_name(raw: &str, mime: &str) -> String {
    let base = raw
        .trim()
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .chars()
        .filter(|c| !c.is_control())
        .take(80)
        .collect::<String>();
    let trimmed = base.trim();
    if trimmed.is_empty() {
        let ext = mime_to_ext(mime).unwrap_or("png");
        format!("image.{ext}")
    } else {
        trimmed.to_string()
    }
}

fn is_valid_attachment_id(id: &str) -> bool {
    let Some((hex_part, ext)) = id.split_once('.') else {
        return false;
    };
    hex_part.len() == 64
        && hex_part.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        && matches!(ext, "png" | "jpg" | "webp" | "gif")
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

pub enum AttachmentStore {
    Disk { dir: PathBuf },
    Memory(Mutex<HashMap<String, Vec<u8>>>),
}

impl AttachmentStore {
    pub fn disk(dir: PathBuf) -> Self {
        Self::Disk { dir }
    }

    pub fn memory() -> Self {
        Self::Memory(Mutex::new(HashMap::new()))
    }

    pub fn save_image(&self, input: &ImageAttachmentInput) -> Result<ImageAttachmentMeta, String> {
        let (clean_name, mime, bytes) = validate_and_decode_image_input(input)?;
        let ext = mime_to_ext(mime).ok_or_else(|| "无法映射图片扩展名".to_string())?;
        let hash = sha256_hex(&bytes);
        let id = format!("{hash}.{ext}");
        let byte_len = bytes.len() as u64;

        match self {
            Self::Disk { dir } => {
                std::fs::create_dir_all(dir)
                    .map_err(|e| format!("无法创建图片附件存储目录 {}：{e}", dir.display()))?;
                let target = dir.join(&id);
                if !target.exists() {
                    let seq = ATTACHMENT_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
                    let tmp = dir.join(format!("{id}.tmp.{}.{seq}", std::process::id()));
                    let write_res = (|| -> std::io::Result<()> {
                        let mut file = std::fs::OpenOptions::new()
                            .create_new(true)
                            .write(true)
                            .open(&tmp)?;
                        file.write_all(&bytes)?;
                        file.sync_all()?;
                        Ok(())
                    })();
                    if let Err(e) = write_res {
                        let _ = std::fs::remove_file(&tmp);
                        return Err(format!("写入临时图片附件失败：{e}"));
                    }
                    if let Err(err) = std::fs::rename(&tmp, &target) {
                        if !target.exists() {
                            let _ = std::fs::remove_file(&tmp);
                            return Err(format!("落盘图片附件失败：{err}"));
                        }
                        let _ = std::fs::remove_file(&tmp);
                    }
                }
            }
            Self::Memory(map) => {
                let mut guard = map
                    .lock()
                    .map_err(|_| "内存图片附件存储锁异常".to_string())?;
                guard.entry(id.clone()).or_insert(bytes);
            }
        }

        Ok(ImageAttachmentMeta {
            id,
            name: clean_name,
            mime_type: mime.to_string(),
            byte_len,
            preview_data_url: None,
        })
    }

    pub fn load_bytes(&self, id: &str) -> Option<Vec<u8>> {
        if !is_valid_attachment_id(id) {
            return None;
        }
        match self {
            Self::Disk { dir } => {
                let path = dir.join(id);
                if !path.is_file() {
                    return None;
                }
                let bytes = std::fs::read(&path).ok()?;
                if bytes.len() > MAX_IMAGE_ATTACHMENT_BYTES {
                    return None;
                }
                Some(bytes)
            }
            Self::Memory(map) => map.lock().ok()?.get(id).cloned(),
        }
    }

    pub fn load_base64(&self, id: &str) -> Option<String> {
        let bytes = self.load_bytes(id)?;
        Some(base64::engine::general_purpose::STANDARD.encode(bytes))
    }

    pub fn load_data_url(&self, id: &str, mime_type: &str) -> Option<String> {
        let b64 = self.load_base64(id)?;
        Some(format!("data:{mime_type};base64,{b64}"))
    }

    pub fn disk_dir(&self) -> Option<&Path> {
        match self {
            Self::Disk { dir } => Some(dir.as_path()),
            Self::Memory(_) => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn sample_png_bytes() -> Vec<u8> {
        // Minimal valid 1x1 PNG header + bytes
        let mut v = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        v.extend_from_slice(&[0, 0, 0, 13, b'I', b'H', b'D', b'R', 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
        v
    }

    #[test]
    fn validates_magic_bytes_mime_whitelist_and_size_limit() {
        let png = sample_png_bytes();
        let encoded = base64::engine::general_purpose::STANDARD.encode(&png);
        let ok = validate_and_decode_image_input(&ImageAttachmentInput {
            name: "shot.png".into(),
            mime_type: "image/png".into(),
            base64_data: encoded.clone(),
        })
        .unwrap();
        assert_eq!(ok.1, "image/png");
        assert_eq!(ok.2, png);

        // Disallowed MIME (SVG)
        let svg_b64 = base64::engine::general_purpose::STANDARD.encode(b"<svg></svg>");
        assert!(validate_and_decode_image_input(&ImageAttachmentInput {
            name: "x.svg".into(),
            mime_type: "image/svg+xml".into(),
            base64_data: svg_b64,
        })
        .is_err());

        // Spoofed MIME: PNG bytes declared as JPEG
        assert!(validate_and_decode_image_input(&ImageAttachmentInput {
            name: "spoof.jpg".into(),
            mime_type: "image/jpeg".into(),
            base64_data: encoded,
        })
        .is_err());

        // Spoofed text bytes declared as PNG
        let fake_b64 = base64::engine::general_purpose::STANDARD.encode(b"not-a-png-file");
        assert!(validate_and_decode_image_input(&ImageAttachmentInput {
            name: "fake.png".into(),
            mime_type: "image/png".into(),
            base64_data: fake_b64,
        })
        .is_err());

        // Oversized (> 4 MiB)
        let mut oversized = sample_png_bytes();
        oversized.resize(MAX_IMAGE_ATTACHMENT_BYTES + 1, 0);
        let big_b64 = base64::engine::general_purpose::STANDARD.encode(&oversized);
        assert!(validate_and_decode_image_input(&ImageAttachmentInput {
            name: "big.png".into(),
            mime_type: "image/png".into(),
            base64_data: big_b64,
        })
        .is_err());
    }

    #[test]
    fn disk_store_persists_by_sha256_and_rejects_traversal_ids() {
        let dir = TempDir::new().unwrap();
        let store = AttachmentStore::disk(dir.path().join("attachments"));
        let input = validate_and_encode_image_bytes("clip.png".into(), &sample_png_bytes()).unwrap();
        let meta = store.save_image(&input).unwrap();
        assert!(meta.preview_data_url.is_none());
        assert!(meta.id.ends_with(".png"));
        assert!(store.load_data_url(&meta.id, &meta.mime_type).unwrap().starts_with("data:image/png;base64,"));
        assert!(store.load_bytes("../secret.png").is_none());
    }
}
