//! The screens (tabs) and the color themes.

use ratcn::{Theme, terminal::Session};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Screen {
    Overview,
    Projects,
    Users,
    Groups,
    Domains,
    Servers,
    Modules,
    Logs,
}

impl Screen {
    pub const ALL: [Self; 8] = [
        Self::Overview,
        Self::Projects,
        Self::Users,
        Self::Groups,
        Self::Domains,
        Self::Servers,
        Self::Modules,
        Self::Logs,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::Overview => "1 Overview",
            Self::Projects => "2 Projects",
            Self::Users => "3 Users",
            Self::Groups => "4 Groups",
            Self::Domains => "5 Domains",
            Self::Servers => "6 Servers",
            Self::Modules => "7 Modules",
            Self::Logs => "8 Logs",
        }
    }

    /// For narrow terminals, all of the same width.
    pub const fn short(self) -> &'static str {
        match self {
            Self::Overview => "1Over",
            Self::Projects => "2Proj",
            Self::Users => "3User",
            Self::Groups => "4Grps",
            Self::Domains => "5Doms",
            Self::Servers => "6Srvs",
            Self::Modules => "7Mods",
            Self::Logs => "8Logs",
        }
    }

    pub const fn tab_id(self) -> &'static str {
        match self {
            Self::Overview => "tab_0",
            Self::Projects => "tab_1",
            Self::Users => "tab_2",
            Self::Groups => "tab_3",
            Self::Domains => "tab_4",
            Self::Servers => "tab_5",
            Self::Modules => "tab_6",
            Self::Logs => "tab_7",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThemeChoice {
    Adaptive,
    Preset(usize),
}

impl ThemeChoice {
    pub fn from_name(name: &str) -> Option<Self> {
        match name.trim().to_lowercase().as_str() {
            "adaptive" => Some(Self::Adaptive),
            "default" => Some(Self::Preset(0)),
            "terminal" => Some(Self::Preset(1)),
            "catppuccin" => Some(Self::Preset(2)),
            "gruvbox" => Some(Self::Preset(3)),
            "nord" => Some(Self::Preset(4)),
            "tokyo-night" | "tokyonight" => Some(Self::Preset(5)),
            "solarized" => Some(Self::Preset(6)),
            _ => None,
        }
    }

    pub fn next(self) -> Self {
        let presets = Theme::presets();
        match self {
            Self::Adaptive => Self::Preset(0),
            Self::Preset(i) if i + 1 < presets.len() => Self::Preset(i + 1),
            Self::Preset(_) => Self::Adaptive,
        }
    }

    pub fn resolve(self, session: &Session) -> Theme {
        match self {
            Self::Adaptive => session.theme_with_fallback(Theme::default_dark()),
            Self::Preset(i) => Theme::presets()
                .get(i)
                .copied()
                .unwrap_or_else(Theme::default_dark),
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Adaptive => "Adaptive",
            Self::Preset(i) => Theme::presets().get(i).map_or("Default", |t| t.name),
        }
    }

    pub fn config_name(self) -> &'static str {
        match self {
            Self::Adaptive => "adaptive",
            Self::Preset(0) => "default",
            Self::Preset(1) => "terminal",
            Self::Preset(2) => "catppuccin",
            Self::Preset(3) => "gruvbox",
            Self::Preset(4) => "nord",
            Self::Preset(5) => "tokyo-night",
            Self::Preset(6) => "solarized",
            Self::Preset(_) => "default",
        }
    }
}
