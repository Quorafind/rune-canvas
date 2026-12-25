//! Rune Canvas 原生桌面端配色主题注册表（与 `web/themes.js` 保持 1:1 映射）。
//! 切换主题仅影响渲染层与 1–6 号预设色板解析，绝不改写 `.canvas` 源文件中的 `"1"`–`"6"` 色号。
use rune::Color;

/// 写入 JSON Canvas 顶层可选扩展字段的键名。
pub const BOARD_THEME_KEY: &str = canvas_schema::ext::RUNE_THEME;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum ThemeId {
    #[default]
    Default,
    Parchment,
    Morandi,
    Nord,
    Blueprint,
    Botanical,
    Sakura,
    Minimal,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ThemeColors {
    pub paper: u32,
    pub card: u32,
    pub ink: u32,
    pub dim: u32,
    pub accent: u32,
    pub accent_hover: u32,
    pub line: u32,
    pub hover: u32,
    pub dot: u32,
    pub palette: [u32; 6],
}

impl ThemeColors {
    pub fn paper(&self) -> Color {
        Color::srgb(self.paper)
    }
    pub fn card(&self) -> Color {
        Color::srgb(self.card)
    }
    pub fn ink(&self) -> Color {
        Color::srgb(self.ink)
    }
    pub fn dim(&self) -> Color {
        Color::srgb(self.dim)
    }
    pub fn accent(&self) -> Color {
        Color::srgb(self.accent)
    }
    pub fn accent_hover(&self) -> Color {
        Color::srgb(self.accent_hover)
    }
    pub fn line(&self) -> Color {
        Color::srgb(self.line)
    }
    pub fn hover(&self) -> Color {
        Color::srgb(self.hover)
    }
}

pub const DEFAULT_PALETTE: [u32; 6] = [
    0xd45151, 0xdc8746, 0xc69b29, 0x43916c, 0x348eaf, 0x8a64c1,
];

const THEME_DEFAULT: ThemeColors = ThemeColors {
    paper: 0xf6f7f4,
    card: 0xffffff,
    ink: 0x213130,
    dim: 0x6c7976,
    accent: 0x22675e,
    accent_hover: 0x1a544e,
    line: 0xdadfdb,
    hover: 0xe9f0ed,
    dot: 0x9ba9a4,
    palette: DEFAULT_PALETTE,
};

const THEME_PARCHMENT: ThemeColors = ThemeColors {
    paper: 0xf5efe4,
    card: 0xfffdf8,
    ink: 0x30261e,
    dim: 0x78695a,
    accent: 0xa65b3d,
    accent_hover: 0x8d4a30,
    line: 0xe2d7c5,
    hover: 0xefe6d8,
    dot: 0xc8baa4,
    palette: [0xc7564b, 0xd48244, 0xc59c36, 0x5f8d58, 0x4c7f99, 0x8c668f],
};

const THEME_MORANDI: ThemeColors = ThemeColors {
    paper: 0xf1f0ed,
    card: 0xfaf9f7,
    ink: 0x323539,
    dim: 0x757a80,
    accent: 0x5b7689,
    accent_hover: 0x496274,
    line: 0xdedcd7,
    hover: 0xe7e8ea,
    dot: 0xc2c0ba,
    palette: [0xc87d7d, 0xcfa07a, 0xccb87c, 0x7fa68a, 0x7498b3, 0x9d8bb3],
};

const THEME_NORD: ThemeColors = ThemeColors {
    paper: 0xeceff4,
    card: 0xf8fafc,
    ink: 0x2e3440,
    dim: 0x647082,
    accent: 0x5e81ac,
    accent_hover: 0x4c6f99,
    line: 0xd8dee9,
    hover: 0xe5e9f0,
    dot: 0xb6c0d0,
    palette: [0xbf616a, 0xd08770, 0xd8b263, 0x81a970, 0x5e81ac, 0xb48ead],
};

const THEME_BLUEPRINT: ThemeColors = ThemeColors {
    paper: 0xedf3fb,
    card: 0xffffff,
    ink: 0x1a2b45,
    dim: 0x5c7191,
    accent: 0x2563eb,
    accent_hover: 0x1d4ed8,
    line: 0xcfe0f5,
    hover: 0xe2ecf9,
    dot: 0xa7c2e4,
    palette: [0xe05263, 0xeb8a3e, 0xd9a426, 0x2ea885, 0x3b82f6, 0x8b5cf6],
};

const THEME_BOTANICAL: ThemeColors = ThemeColors {
    paper: 0xeef4ef,
    card: 0xfafdfb,
    ink: 0x1f3327,
    dim: 0x5e7667,
    accent: 0x3b7a57,
    accent_hover: 0x2e6446,
    line: 0xd3e2d7,
    hover: 0xe3eee6,
    dot: 0xaec4b5,
    palette: [0xcc5c5c, 0xd98952, 0xc8a33a, 0x4b9968, 0x3c8f96, 0x846cb8],
};

const THEME_SAKURA: ThemeColors = ThemeColors {
    paper: 0xfaf2f5,
    card: 0xfffcfd,
    ink: 0x3b262d,
    dim: 0x856a73,
    accent: 0xc85577,
    accent_hover: 0xad4162,
    line: 0xecd8df,
    hover: 0xf5e6eb,
    dot: 0xd4b5c0,
    palette: [0xd96277, 0xe09168, 0xd4b157, 0x6da682, 0x6498c4, 0xa67cc7],
};

const THEME_MINIMAL: ThemeColors = ThemeColors {
    paper: 0xf4f4f5,
    card: 0xffffff,
    ink: 0x18181b,
    dim: 0x71717a,
    accent: 0x27272a,
    accent_hover: 0x111113,
    line: 0xe4e4e7,
    hover: 0xebebee,
    dot: 0xc4c4cc,
    palette: [0xdc4c4c, 0xe0823d, 0xca9a24, 0x38986b, 0x3680d6, 0x875fd1],
};

impl ThemeId {
    pub const ALL: [Self; 8] = [
        Self::Default,
        Self::Parchment,
        Self::Morandi,
        Self::Nord,
        Self::Blueprint,
        Self::Botanical,
        Self::Sakura,
        Self::Minimal,
    ];

    pub fn from_code(code: &str) -> Option<Self> {
        match code {
            "default" => Some(Self::Default),
            "parchment" => Some(Self::Parchment),
            "morandi" => Some(Self::Morandi),
            "nord" => Some(Self::Nord),
            "blueprint" => Some(Self::Blueprint),
            "botanical" => Some(Self::Botanical),
            "sakura" => Some(Self::Sakura),
            "minimal" => Some(Self::Minimal),
            _ => None,
        }
    }

    pub const fn code(self) -> &'static str {
        match self {
            Self::Default => "default",
            Self::Parchment => "parchment",
            Self::Morandi => "morandi",
            Self::Nord => "nord",
            Self::Blueprint => "blueprint",
            Self::Botanical => "botanical",
            Self::Sakura => "sakura",
            Self::Minimal => "minimal",
        }
    }

    pub const fn name(self) -> &'static str {
        match self {
            Self::Default => "默认跟随",
            Self::Parchment => "羊皮暖纸",
            Self::Morandi => "柔雾莫兰迪",
            Self::Nord => "北欧霜雪",
            Self::Blueprint => "工程蓝图",
            Self::Botanical => "抹茶森语",
            Self::Sakura => "樱花绯雪",
            Self::Minimal => "极简墨白",
        }
    }

    pub const fn colors(self) -> &'static ThemeColors {
        match self {
            Self::Default => &THEME_DEFAULT,
            Self::Parchment => &THEME_PARCHMENT,
            Self::Morandi => &THEME_MORANDI,
            Self::Nord => &THEME_NORD,
            Self::Blueprint => &THEME_BLUEPRINT,
            Self::Botanical => &THEME_BOTANICAL,
            Self::Sakura => &THEME_SAKURA,
            Self::Minimal => &THEME_MINIMAL,
        }
    }
}
