use quick_xml::{events::Event, Reader};
use serde::{Deserialize, Serialize};
use suwifi_core::{error::CoreError, setup::Result};
use suwifi_win32::storage;

const PRESETS: &[&str] = &["Paper", "Pure", "Silk", "Botanical", "Glass"];
const MODES: &[&str] = &["Light", "Dark", "System"];

#[derive(Default, Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CloseAction {
    #[default]
    Tray,
    Exit,
}

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UiPreferences {
    pub preset: String,
    pub mode: String,
    #[serde(default)]
    pub close_action: CloseAction,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision: Option<u64>,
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
        let mut close_action = CloseAction::Tray;
        for item in tag.attributes() {
            let attr = item.ok()?;
            let value = attr.value.to_ascii_lowercase();
            match attr.key.as_ref() {
                "preset" => preset = Some(value),
                "mode" => mode = Some(value),
                "close" => {
                    close_action = match value.as_str() {
                        "tray" => CloseAction::Tray,
                        "exit" => CloseAction::Exit,
                        _ => return None,
                    }
                }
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
            close_action,
            revision: None,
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
        let close = match self.close_action {
            CloseAction::Tray => "Tray",
            CloseAction::Exit => "Exit",
        };
        Some(format!(
            r#"<ui preset="{preset}" mode="{mode}" close="{close}" />"#
        ))
    }
}

fn parse(text: Option<&str>) -> Result<Option<UiPreferences>> {
    text.map(|xml| {
        UiPreferences::decode(xml)
            .ok_or_else(|| CoreError::new("invalidPreferences", "主题偏好文件损坏"))
    })
    .transpose()
}

pub fn read() -> Result<Option<UiPreferences>> {
    parse(storage::read_ui()?.as_deref())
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
                assert_eq!(prefs.close_action, CloseAction::Tray);
                for action in ["Tray", "Exit"] {
                    let xml = format!(r#"<ui preset="{preset}" mode="{mode}" close="{action}" />"#);
                    let prefs = UiPreferences::decode(&xml.to_lowercase()).unwrap();
                    assert_eq!(prefs.encode().unwrap(), xml);
                    assert_eq!(
                        serde_json::to_value(prefs).unwrap()["closeAction"],
                        action.to_lowercase()
                    );
                }
            }
        }
    }

    #[test]
    fn revision_is_ipc_only() {
        let xml = r#"<ui preset="Glass" mode="Dark" close="Exit" />"#;
        let mut prefs = UiPreferences::decode(xml).unwrap();
        assert_eq!(prefs.revision, None);
        assert!(serde_json::to_value(&prefs)
            .unwrap()
            .get("revision")
            .is_none());
        prefs.revision = Some(12);
        assert_eq!(prefs.encode().unwrap(), xml);
    }

    #[test]
    fn damaged_preferences() {
        assert_eq!(parse(None).unwrap(), None);
        for invalid in [
            "",
            "<ui/>",
            r#"<ui preset="Unknown" mode="Light" />"#,
            r#"<ui preset="Paper" mode="System" close="Hide" />"#,
            r#"<ui preset="Paper" mode="System" other="Exit" />"#,
            r#"<ui preset="Glass" mode="Light" /><ui/>"#,
            "<!DOCTYPE ui><ui/>",
        ] {
            assert_eq!(parse(Some(invalid)).unwrap_err().kind, "invalidPreferences");
        }
    }
}
