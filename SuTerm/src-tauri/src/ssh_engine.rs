use std::fs;
use std::path::{Path, PathBuf};

const INPUT_ESCAPE: char = '\u{e100}';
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
    for (name, content) in ENGINE_FILES {
        fs::write(directory.join(name), content)
            .map_err(|error| format!("无法准备内置 OpenSSH 文件 {name}：{error}"))?;
    }
    Ok(directory.join("ssh.exe"))
}

pub fn encode_text(text: String) -> Vec<u8> {
    text.replace(INPUT_ESCAPE, "\u{e100}\u{e100}").into_bytes()
}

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
