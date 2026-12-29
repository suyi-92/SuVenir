use quick_xml::{events::Event, Reader};
use serde::{Deserialize, Serialize};
use suwifi_core::{error::CoreError, setup::Result};
use suwifi_win32::storage;

const PRESETS: &[&str] = &["Paper", "Pure", "Silk", "Botanical", "Glass"];
const MODES: &[&str] = &["Light", "Dark", "System"];

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UiPreferences {
    preset: String,
    mode: String,
}

impl UiPreferences {
    fn decode(text: &str) -> Option<Self> {
        let mut reader = Reader::from_str(text.trim_start_matches('\u{feff}'));
        reader.config_mut().trim_text(true);
        reader.config_mut().expand_empty_elements = true;
        let mut root = reader.read_event().ok()?;
        if matches!(root, Event::Decl(_)) {
            root = reader.read_event().ok()?;
        }
        let Event::Start(tag) = root else { return None };
        if tag.name().as_ref() != "ui" {
            return None;
        }
        let mut preset = None;
        let mut mode = None;
        for item in tag.attributes() {
            let attr = item.ok()?;
            let value = attr.value.to_ascii_lowercase();
            match attr.key.as_ref() {
                "preset" => preset = Some(value),
                "mode" => mode = Some(value),
                _ => return None,
            }
        }
        if !matches!(reader.read_event().ok()?, Event::End(_))
            || !matches!(reader.read_event().ok()?, Event::Eof)
        {
            return None;
        }
        let prefs = Self {
            preset: preset?,
            mode: mode?,
        };
        prefs.names()?;
        Some(prefs)
    }

    fn names(&self) -> Option<(&'static str, &'static str)> {
        let preset = PRESETS
            .iter()
            .find(|s| s.eq_ignore_ascii_case(&self.preset))?;
        let mode = MODES.iter().find(|s| s.eq_ignore_ascii_case(&self.mode))?;
        Some((preset, mode))
    }

    fn encode(&self) -> Option<String> {
        let (preset, mode) = self.names()?;
        Some(format!(r#"<ui preset="{preset}" mode="{mode}" />"#))
    }
}

pub fn read() -> Result<UiPreferences> {
    Ok(storage::read_ui()?
        .and_then(|s| UiPreferences::decode(&s))
        .unwrap_or_else(|| UiPreferences {
            preset: "paper".into(),
            mode: "light".into(),
        }))
}

pub fn save(req: UiPreferences) -> Result<()> {
    let xml = req
        .encode()
        .ok_or_else(|| CoreError::new("invalidPreferences", "主题偏好无效"))?;
    storage::write_ui(&xml)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn theme_roundtrip() {
        for preset in PRESETS {
            for mode in MODES {
                let xml = format!(r#"<ui preset="{preset}" mode="{mode}" />"#);
                let prefs = UiPreferences::decode(&xml).unwrap();
                assert_eq!(prefs.preset, preset.to_ascii_lowercase());
                assert_eq!(prefs.mode, mode.to_ascii_lowercase());
                assert_eq!(prefs.encode().unwrap(), xml);
            }
        }
    }

    #[test]
    fn damaged_preferences() {
        for invalid in [
            "",
            "<ui/>",
            r#"<ui preset="Unknown" mode="Light" />"#,
            r#"<ui preset="Glass" mode="Light" /><ui/>"#,
            "<!DOCTYPE ui><ui/>",
        ] {
            assert!(UiPreferences::decode(invalid).is_none());
        }
    }
}
