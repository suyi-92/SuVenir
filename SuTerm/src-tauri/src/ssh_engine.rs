use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

#[cfg(test)]
const INPUT_ESCAPE: char = '\u{e100}';
#[cfg(test)]
const BYTE_BASE: u32 = 0xe000;

const ENGINE_FILES: &[(&str, &[u8])] = &[
    (
        "ssh.exe",
        include_bytes!("../../vendor/openssh-byte-input/ssh.exe"),
    ),
    (
        "libcrypto.dll",
        include_bytes!("../../vendor/openssh-byte-input/libcrypto.dll"),
    ),
    (
        "ssh-sk-helper.exe",
        include_bytes!("../../vendor/openssh-byte-input/ssh-sk-helper.exe"),
    ),
    (
        "ssh-pkcs11-helper.exe",
        include_bytes!("../../vendor/openssh-byte-input/ssh-pkcs11-helper.exe"),
    ),
    (
        "LICENSE.txt",
        include_bytes!("../../vendor/openssh-byte-input/LICENSE.txt"),
    ),
    (
        "NOTICE.txt",
        include_bytes!("../../vendor/openssh-byte-input/NOTICE.txt"),
    ),
    (
        "LibreSSL-LICENSE.txt",
        include_bytes!("../../vendor/openssh-byte-input/LibreSSL-LICENSE.txt"),
    ),
    (
        "zlib-LICENSE.txt",
        include_bytes!("../../vendor/openssh-byte-input/zlib-LICENSE.txt"),
    ),
];

pub fn prepare(directory: &Path) -> Result<PathBuf, String> {
    static VERIFIED: OnceLock<Result<(), String>> = OnceLock::new();
    VERIFIED.get_or_init(verify_embedded_runtime).clone()?;
    for (name, content) in ENGINE_FILES {
        fs::write(directory.join(name), content)
            .map_err(|error| format!("无法准备内置 OpenSSH 文件 {name}：{error}"))?;
    }
    Ok(directory.join("ssh.exe"))
}

fn verify_embedded_runtime() -> Result<(), String> {
    let manifest: serde_json::Value = serde_json::from_str(include_str!(
        "../../vendor/openssh-byte-input/manifest.json"
    ))
    .map_err(|error| format!("内置 OpenSSH manifest 无效：{error}"))?;
    if manifest["schemaVersion"] != 1
        || manifest["statusProtocol"]["version"] != 1
        || manifest["forwardingProtocol"]["version"] != 2
        || manifest["brokerProtocol"]["version"] != 3
        || manifest["brokerProtocol"]["outputSources"]["version"] != 1
        || manifest["brokerProtocol"]["localInput"]["version"] != 1
        || manifest["brokerProtocol"]["passwordAuthentication"]["version"] != 1
    {
        return Err("内置 OpenSSH 协议版本不匹配，请重新构建固定引擎资源".into());
    }
    let patch_hash = format!(
        "{:x}",
        Sha256::digest(include_bytes!("../../patches/openssh-byte-input.patch"))
    );
    if manifest["build"]["patchSha256"].as_str() != Some(patch_hash.as_str()) {
        return Err("内置 OpenSSH 补丁版本与 manifest 不匹配".into());
    }
    let files = manifest["files"]
        .as_array()
        .ok_or("内置 OpenSSH 文件清单无效")?;
    for (name, content) in ENGINE_FILES {
        let expected = files
            .iter()
            .find(|file| file["name"].as_str() == Some(name))
            .ok_or_else(|| format!("内置 OpenSSH 缺少文件记录 {name}"))?;
        let hash = format!("{:x}", Sha256::digest(content));
        if expected["bytes"].as_u64() != Some(content.len() as u64)
            || expected["sha256"].as_str() != Some(hash.as_str())
        {
            return Err(format!("内置 OpenSSH 文件校验不匹配 {name}"));
        }
    }
    Ok(())
}

#[cfg(test)]
pub fn encode_text(text: String) -> Vec<u8> {
    // ConPTY asks the frontend for a cursor position while initializing. Its
    // complete CPR response must reach the console input parser. Other escape
    // sequences belong to the remote PTY and must bypass that second parser.
    let cursor_report = text
        .strip_prefix("\u{1b}[")
        .and_then(|report| report.strip_suffix('R'))
        .and_then(|position| position.split_once(';'))
        .is_some_and(|(row, column)| {
            !row.is_empty()
                && !column.is_empty()
                && row.bytes().all(|byte| byte.is_ascii_digit())
                && column.bytes().all(|byte| byte.is_ascii_digit())
        });
    let text = text.replace(INPUT_ESCAPE, "\u{e100}\u{e100}");
    if cursor_report {
        text.into_bytes()
    } else {
        text.replace('\u{1b}', "\u{e100}\u{e01b}").into_bytes()
    }
}

#[cfg(test)]
pub fn encode_binary(data: Vec<u8>) -> Vec<u8> {
    let mut encoded = String::with_capacity(data.len() * 6);
    for byte in data {
        encoded.push(INPUT_ESCAPE);
        // Every byte maps to one BMP private-use character, U+E000 through U+E0FF.
        encoded.push(char::from_u32(BYTE_BASE + u32::from(byte)).unwrap());
    }
    encoded.into_bytes()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn decode_transport(encoded: &[u8]) -> Vec<u8> {
        let text = std::str::from_utf8(encoded).unwrap();
        let mut characters = text.chars();
        let mut decoded = Vec::new();
        let mut buffer = [0; 4];
        while let Some(character) = characters.next() {
            if character != INPUT_ESCAPE {
                decoded.extend_from_slice(character.encode_utf8(&mut buffer).as_bytes());
                continue;
            }
            let escaped = characters.next().unwrap();
            if escaped == INPUT_ESCAPE {
                decoded.extend_from_slice(INPUT_ESCAPE.encode_utf8(&mut buffer).as_bytes());
            } else {
                let value = u32::from(escaped) - BYTE_BASE;
                assert!(value <= u8::MAX.into());
                decoded.push(value as u8);
            }
        }
        decoded
    }

    #[test]
    fn binary_encoding_round_trips_every_byte() {
        let data: Vec<u8> = (0..=255).collect();
        let encoded = encode_binary(data.clone());
        assert_eq!(encoded.len(), 6 * data.len());
        assert_eq!(decode_transport(&encoded), data);
    }

    #[test]
    fn text_encoding_quotes_the_escape_and_preserves_unicode() {
        let text = "SSH \u{e100}\u{e000}中文😀\r\n";
        let encoded = encode_text(text.to_owned());
        assert_eq!(
            std::str::from_utf8(&encoded).unwrap(),
            "SSH \u{e100}\u{e100}\u{e000}中文😀\r\n"
        );
        assert_eq!(decode_transport(&encoded), text.as_bytes());
    }

    #[test]
    fn text_terminal_sequences_bypass_console_parsing() {
        for text in [
            "\u{1b}[?1;2c\u{1b}[>0;10;1c",
            "\u{1b}]10;rgb:ffff/ffff/ffff\u{1b}\\",
            "\u{1b}",
            "\u{1b}[A\u{1b}[D",
            "\u{1b}[200~中文\u{e100}😀\r\n\u{1b}[201~",
            "before\u{1b}[1;1Rafter",
            "\u{1b}[?1;1R",
        ] {
            let encoded = encode_text(text.to_owned());
            assert!(!encoded.contains(&27), "{text:?}");
            assert_eq!(decode_transport(&encoded), text.as_bytes());
        }
    }

    #[test]
    fn complete_console_cursor_reports_remain_console_input() {
        for text in ["\u{1b}[1;1R", "\u{1b}[33;121R"] {
            assert_eq!(encode_text(text.to_owned()), text.as_bytes());
        }
        for text in ["\u{1b}[;1R", "\u{1b}[1;R", "\u{1b}[1;1;2R"] {
            assert!(!encode_text(text.to_owned()).contains(&27));
        }
    }

    #[test]
    fn text_and_binary_frames_preserve_their_input_order() {
        let before = "before\u{e100}😀";
        let after = "\u{e000}中文after";
        let binary = vec![0, 27, 128, 137, 255];
        let encoded = [
            encode_text(before.to_owned()),
            encode_binary(binary.clone()),
            encode_text(after.to_owned()),
        ]
        .concat();
        let expected = [before.as_bytes(), binary.as_slice(), after.as_bytes()].concat();
        assert_eq!(decode_transport(&encoded), expected);
    }

    #[test]
    fn preparation_extracts_each_embedded_runtime_file() {
        let directory = tempfile::tempdir().unwrap();
        let executable = prepare(directory.path()).unwrap();
        assert_eq!(executable, directory.path().join("ssh.exe"));
        for (name, content) in ENGINE_FILES {
            assert_eq!(fs::read(directory.path().join(name)).unwrap(), *content);
        }
    }

    #[test]
    fn preparation_reports_an_unwritable_destination() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let error = prepare(file.path()).unwrap_err();
        assert!(error.contains("ssh.exe"));
    }
}
