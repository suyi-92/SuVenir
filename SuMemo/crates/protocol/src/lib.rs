use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ItemKind {
    Note,
    Todo,
    Event,
}

impl ItemKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Note => "note",
            Self::Todo => "todo",
            Self::Event => "event",
        }
    }

    pub fn from_db(value: &str) -> Self {
        match value {
            "todo" => Self::Todo,
            "event" => Self::Event,
            _ => Self::Note,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ItemStatus {
    Open,
    Done,
    Cancelled,
}

impl ItemStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Done => "done",
            Self::Cancelled => "cancelled",
        }
    }

    pub fn from_db(value: &str) -> Self {
        match value {
            "done" => Self::Done,
            "cancelled" => Self::Cancelled,
            _ => Self::Open,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NoteColor {
    Default,
    Cream,
    Amber,
    Peach,
    Rose,
    Berry,
    Mint,
    Sage,
    Teal,
    Sky,
    Indigo,
    Lavender,
}

impl NoteColor {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Default => "default",
            Self::Cream => "cream",
            Self::Amber => "amber",
            Self::Peach => "peach",
            Self::Rose => "rose",
            Self::Berry => "berry",
            Self::Mint => "mint",
            Self::Sage => "sage",
            Self::Teal => "teal",
            Self::Sky => "sky",
            Self::Indigo => "indigo",
            Self::Lavender => "lavender",
        }
    }

    pub fn from_db(value: &str) -> Self {
        match value {
            "cream" => Self::Cream,
            "amber" => Self::Amber,
            "peach" => Self::Peach,
            "rose" => Self::Rose,
            "berry" => Self::Berry,
            "mint" => Self::Mint,
            "sage" => Self::Sage,
            "teal" => Self::Teal,
            "sky" => Self::Sky,
            "indigo" => Self::Indigo,
            "lavender" => Self::Lavender,
            _ => Self::Default,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StickyWidgetType {
    Note,
    TodoView,
    Quadrant,
    Calendar,
    Countdown,
    Board,
}

impl StickyWidgetType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Note => "note",
            Self::TodoView => "todo_view",
            Self::Quadrant => "quadrant",
            Self::Calendar => "calendar",
            Self::Countdown => "countdown",
            Self::Board => "board",
        }
    }

    pub fn from_db(value: &str) -> Self {
        match value {
            "todo_view" => Self::TodoView,
            "quadrant" => Self::Quadrant,
            "calendar" => Self::Calendar,
            "countdown" => Self::Countdown,
            "board" => Self::Board,
            _ => Self::Note,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PinLayer {
    DesktopEmbed,
    Normal,
    AlwaysOnTop,
}

impl PinLayer {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::DesktopEmbed => "desktop_embed",
            Self::Normal => "normal",
            Self::AlwaysOnTop => "always_on_top",
        }
    }

    pub fn from_db(value: &str) -> Self {
        match value {
            "normal" => Self::Normal,
            "always_on_top" => Self::AlwaysOnTop,
            _ => Self::DesktopEmbed,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EdgeDock {
    None,
    Top,
    Left,
    Right,
}

impl EdgeDock {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Top => "top",
            Self::Left => "left",
            Self::Right => "right",
        }
    }

    pub fn from_db(value: &str) -> Self {
        match value {
            "top" => Self::Top,
            "left" => Self::Left,
            "right" => Self::Right,
            _ => Self::None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: String,
    pub name: String,
    pub icon: String,
    pub color: String,
    pub sort_order: f64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub kind: ItemKind,
    pub title: String,
    pub content_md: String,
    pub folder_id: String,
    pub parent_id: Option<String>,
    pub status: ItemStatus,
    pub importance: bool,
    pub urgency: bool,
    pub start_at: Option<i64>,
    pub due_at: Option<i64>,
    pub all_day: bool,
    pub color_token: NoteColor,
    pub pinned: bool,
    pub archived: bool,
    pub sort_order: f64,
    pub tags: Vec<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub completed_at: Option<i64>,
    pub trashed_at: Option<i64>,
    pub sync_version: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StickyWindowConfig {
    pub id: String,
    pub widget_type: StickyWidgetType,
    pub target_item_id: Option<String>,
    pub target_folder_id: Option<String>,
    pub title: String,
    pub color_token: NoteColor,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub monitor_id: Option<String>,
    pub pin_layer: PinLayer,
    pub click_through: bool,
    pub edge_dock: EdgeDock,
    pub opacity: f64,
    pub collapsed: bool,
    pub visible: bool,
    #[serde(default)]
    pub tabs_json: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub theme_preset: String,
    pub theme_mode: String,
    pub close_to_tray: bool,
    pub launch_at_login: bool,
    pub global_new_note_shortcut: String,
    pub global_toggle_main_shortcut: String,
    pub default_pin_layer: PinLayer,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme_preset: "pure".to_string(),
            theme_mode: "light".to_string(),
            close_to_tray: true,
            launch_at_login: false,
            global_new_note_shortcut: "Alt+N".to_string(),
            global_toggle_main_shortcut: "Ctrl+Shift+M".to_string(),
            default_pin_layer: PinLayer::Normal,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSnapshot {
    pub revision: u64,
    pub folders: Vec<Folder>,
    pub items: Vec<Item>,
    pub tags: Vec<String>,
    pub sticky_windows: Vec<StickyWindowConfig>,
    pub settings: AppSettings,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub item_id: String,
    pub kind: ItemKind,
    pub title: String,
    pub snippet: String,
    pub folder_id: String,
    pub status: ItemStatus,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateItemInput {
    pub kind: Option<ItemKind>,
    pub title: String,
    pub content_md: Option<String>,
    pub folder_id: Option<String>,
    pub parent_id: Option<String>,
    pub importance: Option<bool>,
    pub urgency: Option<bool>,
    pub start_at: Option<i64>,
    pub due_at: Option<i64>,
    pub all_day: Option<bool>,
    pub color_token: Option<NoteColor>,
    pub pinned: Option<bool>,
    pub tags: Option<Vec<String>>,
    pub origin_window_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateItemInput {
    pub id: String,
    pub kind: Option<ItemKind>,
    pub title: Option<String>,
    pub content_md: Option<String>,
    pub folder_id: Option<String>,
    pub status: Option<ItemStatus>,
    pub importance: Option<bool>,
    pub urgency: Option<bool>,
    pub start_at: Option<Option<i64>>,
    pub due_at: Option<Option<i64>>,
    pub all_day: Option<bool>,
    pub color_token: Option<NoteColor>,
    pub pinned: Option<bool>,
    pub archived: Option<bool>,
    pub sort_order: Option<f64>,
    pub tags: Option<Vec<String>>,
    pub origin_window_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateFolderInput {
    pub name: String,
    pub icon: Option<String>,
    pub color: Option<String>,
    pub origin_window_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameFolderInput {
    pub id: String,
    pub name: String,
    pub origin_window_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenStickyInput {
    pub id: Option<String>,
    pub widget_type: StickyWidgetType,
    pub target_item_id: Option<String>,
    pub target_folder_id: Option<String>,
    pub title: Option<String>,
    pub color_token: Option<NoteColor>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub pin_layer: Option<PinLayer>,
    pub opacity: Option<f64>,
    pub tabs_json: Option<String>,
    pub origin_window_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchStickyInput {
    pub id: String,
    pub title: Option<String>,
    pub color_token: Option<NoteColor>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub monitor_id: Option<Option<String>>,
    pub pin_layer: Option<PinLayer>,
    pub click_through: Option<bool>,
    pub edge_dock: Option<EdgeDock>,
    pub opacity: Option<f64>,
    pub collapsed: Option<bool>,
    pub visible: Option<bool>,
    pub tabs_json: Option<Option<String>>,
    pub origin_window_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StateChangedEvent {
    pub revision: u64,
    pub origin_window_id: Option<String>,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeChangedEvent {
    pub theme_preset: String,
    pub theme_mode: String,
    pub origin_window_id: Option<String>,
}
