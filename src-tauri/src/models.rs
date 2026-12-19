use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MatchPreset {
    Campo,
    Society,
    Futsal,
    Custom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClockDirection {
    Up,
    Down,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MatchPeriod {
    PreMatch,
    FirstHalf,
    HalfTime,
    SecondHalf,
    ExtraFirst,
    ExtraSecond,
    Penalties,
    FullTime,
}

impl MatchPeriod {
    pub fn label(&self) -> &'static str {
        match self {
            MatchPeriod::PreMatch => "PRÉ",
            MatchPeriod::FirstHalf => "1º T",
            MatchPeriod::HalfTime => "INT",
            MatchPeriod::SecondHalf => "2º T",
            MatchPeriod::ExtraFirst => "PRO 1",
            MatchPeriod::ExtraSecond => "PRO 2",
            MatchPeriod::Penalties => "PÊN",
            MatchPeriod::FullTime => "FIM",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TeamSide {
    Home,
    Away,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClockState {
    pub running: bool,
    pub direction: ClockDirection,
    pub period_duration_ms: i64,
    pub accumulated_ms: i64,
    pub started_at_epoch_ms: Option<i64>,
    pub added_time_min: u32,
    pub show_added_time: bool,
}

impl ClockState {
    pub fn for_preset(preset: MatchPreset) -> Self {
        match preset {
            MatchPreset::Campo => Self {
                running: false,
                direction: ClockDirection::Up,
                period_duration_ms: 45 * 60 * 1000,
                accumulated_ms: 0,
                started_at_epoch_ms: None,
                added_time_min: 0,
                show_added_time: false,
            },
            MatchPreset::Society => Self {
                running: false,
                direction: ClockDirection::Up,
                period_duration_ms: 25 * 60 * 1000,
                accumulated_ms: 0,
                started_at_epoch_ms: None,
                added_time_min: 0,
                show_added_time: false,
            },
            MatchPreset::Futsal => Self {
                running: false,
                direction: ClockDirection::Down,
                period_duration_ms: 20 * 60 * 1000,
                accumulated_ms: 0,
                started_at_epoch_ms: None,
                added_time_min: 0,
                show_added_time: false,
            },
            MatchPreset::Custom => Self {
                running: false,
                direction: ClockDirection::Up,
                period_duration_ms: 45 * 60 * 1000,
                accumulated_ms: 0,
                started_at_epoch_ms: None,
                added_time_min: 0,
                show_added_time: false,
            },
        }
    }

    pub fn elapsed_ms(&self, now_epoch_ms: i64) -> i64 {
        let live = if self.running {
            self.started_at_epoch_ms
                .map(|s| (now_epoch_ms - s).max(0))
                .unwrap_or(0)
        } else {
            0
        };
        (self.accumulated_ms + live).max(0)
    }

    pub fn current_minute(&self, now_epoch_ms: i64) -> u32 {
        let elapsed = self.elapsed_ms(now_epoch_ms);
        ((elapsed / 60_000) as u32) + 1
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Player {
    pub id: String,
    pub number: u32,
    pub name: String,
    pub position: String,
    pub starter: bool,
    pub yellow_cards: u8,
    pub red_card: bool,
    pub goals: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TeamState {
    pub team_id: Option<String>,
    pub name: String,
    pub short_name: String,
    pub primary_color: String,
    pub secondary_color: String,
    pub logo_url: Option<String>,
    pub score: u32,
    pub aggregate_score: Option<u32>,
    pub red_cards: u32,
    pub fouls: u32,
    pub max_fouls: u32,
    pub timeouts: u32,
    pub coach: String,
    pub formation: String,
    pub players: Vec<Player>,
}

impl TeamState {
    pub fn default_home() -> Self {
        Self {
            team_id: None,
            name: "Time Casa".to_string(),
            short_name: "CAS".to_string(),
            primary_color: "#0ea5e9".to_string(),
            secondary_color: "#ffffff".to_string(),
            logo_url: None,
            score: 0,
            aggregate_score: None,
            red_cards: 0,
            fouls: 0,
            max_fouls: 5,
            timeouts: 1,
            coach: "Técnico Casa".to_string(),
            formation: "4-3-3".to_string(),
            players: vec![
                Player { id: Uuid::new_v4().to_string(), number: 1, name: "Lucas Silva".into(), position: "GOL".into(), starter: true, yellow_cards: 0, red_card: false, goals: 0 },
                Player { id: Uuid::new_v4().to_string(), number: 9, name: "Gabriel Costa".into(), position: "ATA".into(), starter: true, yellow_cards: 0, red_card: false, goals: 0 },
                Player { id: Uuid::new_v4().to_string(), number: 10, name: "Matheus Rocha".into(), position: "MEI".into(), starter: true, yellow_cards: 0, red_card: false, goals: 0 },
                Player { id: Uuid::new_v4().to_string(), number: 11, name: "Rafael Lima".into(), position: "ATA".into(), starter: true, yellow_cards: 0, red_card: false, goals: 0 },
            ],
        }
    }

    pub fn default_away() -> Self {
        Self {
            team_id: None,
            name: "Time Visitante".to_string(),
            short_name: "VIS".to_string(),
            primary_color: "#ef4444".to_string(),
            secondary_color: "#ffffff".to_string(),
            logo_url: None,
            score: 0,
            aggregate_score: None,
            red_cards: 0,
            fouls: 0,
            max_fouls: 5,
            timeouts: 1,
            coach: "Técnico Visitante".to_string(),
            formation: "4-4-2".to_string(),
            players: vec![
                Player { id: Uuid::new_v4().to_string(), number: 1, name: "Pedro Alves".into(), position: "GOL".into(), starter: true, yellow_cards: 0, red_card: false, goals: 0 },
                Player { id: Uuid::new_v4().to_string(), number: 7, name: "Bruno Martins".into(), position: "ATA".into(), starter: true, yellow_cards: 0, red_card: false, goals: 0 },
                Player { id: Uuid::new_v4().to_string(), number: 8, name: "Diego Souza".into(), position: "MEI".into(), starter: true, yellow_cards: 0, red_card: false, goals: 0 },
                Player { id: Uuid::new_v4().to_string(), number: 9, name: "Thiago Mendes".into(), position: "ATA".into(), starter: true, yellow_cards: 0, red_card: false, goals: 0 },
            ],
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PenaltyKick {
    Scored,
    Missed,
    Pending,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PenaltyShootout {
    pub home: Vec<PenaltyKick>,
    pub away: Vec<PenaltyKick>,
}

impl Default for PenaltyShootout {
    fn default() -> Self {
        Self {
            home: vec![PenaltyKick::Pending; 5],
            away: vec![PenaltyKick::Pending; 5],
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MatchEventKind {
    Goal,
    OwnGoal,
    PenaltyGoal,
    YellowCard,
    SecondYellow,
    RedCard,
    Substitution,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MatchEvent {
    pub id: String,
    pub kind: MatchEventKind,
    pub team: TeamSide,
    pub minute: u32,
    pub period: MatchPeriod,
    pub player_name: String,
    pub player_number: Option<u32>,
    pub assist_name: Option<String>,
    pub player_out_name: Option<String>,
    pub player_out_number: Option<u32>,
    pub timestamp_iso: String,
    pub stream_elapsed_sec: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MatchStats {
    pub home_possession: u8,
    pub home_shots: u32,
    pub away_shots: u32,
    pub home_shots_on_target: u32,
    pub away_shots_on_target: u32,
    pub home_corners: u32,
    pub away_corners: u32,
    pub home_fouls: u32,
    pub away_fouls: u32,
    pub home_offsides: u32,
    pub away_offsides: u32,
    pub home_saves: u32,
    pub away_saves: u32,
}

impl Default for MatchStats {
    fn default() -> Self {
        Self {
            home_possession: 50,
            home_shots: 0,
            away_shots: 0,
            home_shots_on_target: 0,
            away_shots_on_target: 0,
            home_corners: 0,
            away_corners: 0,
            home_fouls: 0,
            away_fouls: 0,
            home_offsides: 0,
            away_offsides: 0,
            home_saves: 0,
            away_saves: 0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SponsorTier {
    Master,
    Gold,
    Support,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SponsorBgMode {
    Transparent,
    Light,
    Dark,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Sponsor {
    pub id: String,
    pub name: String,
    pub logo_url: String,
    pub tagline: Option<String>,
    pub qr_url: Option<String>,
    pub tier: SponsorTier,
    pub bg_mode: SponsorBgMode,
    pub duration_sec: u32,
    pub active: bool,
    pub order: i32,
    pub event_bindings: Vec<String>,
    pub impressions: u64,
    pub total_display_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SponsorsConfig {
    pub enabled: bool,
    pub show_in_scorebug: bool,
    pub show_corner_bug: bool,
    pub auto_banner_interval_min: u32,
    pub active_banner_sponsor_id: Option<String>,
    pub sponsors: Vec<Sponsor>,
}

impl Default for SponsorsConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            show_in_scorebug: true,
            show_corner_bug: false,
            auto_banner_interval_min: 0,
            active_banner_sponsor_id: None,
            sponsors: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct LowerThird {
    pub title: String,
    pub subtitle: String,
    pub badge: String,
    pub visible: bool,
    pub preview: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VarStatus {
    Checking,
    Confirmed,
    Disallowed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VarState {
    pub active: bool,
    pub status: VarStatus,
    pub reason: String,
}

impl Default for VarState {
    fn default() -> Self {
        Self {
            active: false,
            status: VarStatus::Checking,
            reason: "Possível Gol".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OverlayCue {
    pub scorebug_visible: bool,
    pub show_fouls: bool,
    pub matchup_visible: bool,
    pub lineups_visible: bool,
    pub lineups_team: String, // "home" | "away" | "both"
    pub stats_visible: bool,
    pub halftime_visible: bool,
    pub penalties_visible: bool,
    pub lower_third: LowerThird,
    pub var_state: VarState,
    pub ticker_visible: bool,
    pub ticker_text: String,
    pub channel_logo_url: Option<String>,
}

impl Default for OverlayCue {
    fn default() -> Self {
        Self {
            scorebug_visible: true,
            show_fouls: false,
            matchup_visible: false,
            lineups_visible: false,
            lineups_team: "both".to_string(),
            stats_visible: false,
            halftime_visible: false,
            penalties_visible: false,
            lower_third: LowerThird::default(),
            var_state: VarState::default(),
            ticker_visible: false,
            ticker_text: "Acompanhe ao vivo • Inscreva-se no canal e deixe o like!".to_string(),
            channel_logo_url: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThemeConfig {
    pub theme: String,        // "broadcast" | "champions" | "clean" | "varzea" | "premier" | "libertadores" | "glass" | "neumorph" | "retro" | "neon" | "light"
    pub position: String,     // "top-left" | "top-center" | "bottom-center"
    pub scale: f32,
    pub safe_margin_px: u32,
    pub custom_css: String,
    pub sound_enabled: bool,
}

impl Default for ThemeConfig {
    fn default() -> Self {
        Self {
            theme: "broadcast".to_string(),
            position: "top-left".to_string(),
            scale: 1.0,
            safe_margin_px: 36,
            custom_css: String::new(),
            sound_enabled: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObsConfig {
    pub enabled: bool,
    pub host: String,
    pub port: u16,
    pub password: String,
    pub auto_switch_scenes: bool,
    pub scene_prematch: String,
    pub scene_live: String,
    pub scene_halftime: String,
    pub scene_fulltime: String,
}

impl Default for ObsConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            host: "127.0.0.1".to_string(),
            port: 4455,
            password: String::new(),
            auto_switch_scenes: false,
            scene_prematch: "Pre-Jogo".to_string(),
            scene_live: "Jogo Ao Vivo".to_string(),
            scene_halftime: "Intervalo".to_string(),
            scene_fulltime: "Encerramento".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MatchMeta {
    pub competition: String,
    pub round: String,
    pub stadium: String,
    pub date_label: String,
    pub referee: String,
    pub stream_started_epoch_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MatchState {
    pub id: String,
    pub preset: MatchPreset,
    pub meta: MatchMeta,
    pub home: TeamState,
    pub away: TeamState,
    pub clock: ClockState,
    pub period: MatchPeriod,
    pub penalties: PenaltyShootout,
    pub events: Vec<MatchEvent>,
    pub stats: MatchStats,
    pub overlay: OverlayCue,
    pub theme: ThemeConfig,
    pub sponsors: SponsorsConfig,
    pub obs: ObsConfig,
    pub pin: Option<String>,
}

impl Default for MatchState {
    fn default() -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            preset: MatchPreset::Campo,
            meta: MatchMeta {
                competition: "Campeonato Local".to_string(),
                round: "Rodada 1".to_string(),
                stadium: "Estádio Municipal".to_string(),
                date_label: chrono::Local::now().format("%d/%m/%Y • %H:%M").to_string(),
                referee: String::new(),
                stream_started_epoch_ms: Some(chrono::Utc::now().timestamp_millis()),
            },
            home: TeamState::default_home(),
            away: TeamState::default_away(),
            clock: ClockState::for_preset(MatchPreset::Campo),
            period: MatchPeriod::FirstHalf,
            penalties: PenaltyShootout::default(),
            events: Vec::new(),
            stats: MatchStats::default(),
            overlay: OverlayCue::default(),
            theme: ThemeConfig::default(),
            sponsors: SponsorsConfig::default(),
            obs: ObsConfig::default(),
            pin: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedTeam {
    pub id: String,
    pub name: String,
    pub short_name: String,
    pub primary_color: String,
    pub secondary_color: String,
    pub logo_url: Option<String>,
    pub coach: String,
    pub formation: String,
    pub players: Vec<Player>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServerInfo {
    pub port: u16,
    pub mdns_host: String,
    pub mdns_active: bool,
    pub local_ip: String,
    pub overlay_url: String,
    pub overlay_ip_url: String,
    pub control_url: String,
    pub control_ip_url: String,
    pub pin_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerMessage {
    FullState {
        state: MatchState,
        server_time_ms: i64,
        can_undo: bool,
        can_redo: bool,
    },
    Animation {
        kind: String,
        payload: serde_json::Value,
    },
}
