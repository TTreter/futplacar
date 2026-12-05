use crate::models::*;
use crate::obs;
use crate::storage::Storage;
use serde::Deserialize;
use serde_json::json;
use std::sync::{Arc, RwLock};
use tokio::sync::broadcast;
use uuid::Uuid;

const MAX_UNDO: usize = 50;

pub struct AppState {
    pub match_state: RwLock<MatchState>,
    undo_stack: RwLock<Vec<MatchState>>,
    redo_stack: RwLock<Vec<MatchState>>,
    pub tx: broadcast::Sender<ServerMessage>,
    pub storage: Arc<Storage>,
    pub server_info: RwLock<ServerInfo>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum ClientAction {
    // Score & quick actions
    Goal {
        team: TeamSide,
        delta: i32,
        #[serde(default)]
        player_name: Option<String>,
        #[serde(default)]
        player_number: Option<u32>,
        #[serde(default)]
        assist_name: Option<String>,
        #[serde(default)]
        kind: Option<MatchEventKind>,
        #[serde(default)]
        animate: bool,
    },
    SwapTeams,
    NewMatch {
        preset: Option<MatchPreset>,
    },
    SetPreset {
        preset: MatchPreset,
    },

    // Clock
    ClockStart,
    ClockPause,
    ClockToggle,
    ClockReset,
    ClockAdjust {
        delta_ms: i64,
    },
    ClockSet {
        ms: i64,
    },
    SetAddedTime {
        minutes: u32,
        show: bool,
    },
    SetPeriod {
        period: MatchPeriod,
    },

    // Events
    RecordCard {
        team: TeamSide,
        kind: MatchEventKind,
        player_name: String,
        player_number: Option<u32>,
    },
    RecordSubstitution {
        team: TeamSide,
        player_in_name: String,
        player_in_number: Option<u32>,
        player_out_name: String,
        player_out_number: Option<u32>,
    },
    DeleteEvent {
        event_id: String,
    },
    SetFouls {
        team: TeamSide,
        delta: i32,
    },
    SetRedCards {
        team: TeamSide,
        delta: i32,
    },

    // Penalties
    PenaltySet {
        team: TeamSide,
        index: usize,
        kick: PenaltyKick,
    },
    PenaltyAddRound,
    PenaltyReset,

    // Teams & Meta
    UpdateTeam {
        team: TeamSide,
        data: TeamState,
    },
    UpdateMeta {
        meta: MatchMeta,
    },

    // Stats
    UpdateStats {
        stats: MatchStats,
    },
    AdjustStat {
        field: String,
        delta: i32,
    },

    // Overlays / Lower Thirds / VAR / Theme
    UpdateOverlay {
        overlay: OverlayCue,
    },
    UpdateTheme {
        theme: ThemeConfig,
    },
    TriggerVar {
        active: bool,
        status: VarStatus,
        reason: String,
    },

    // Sponsors
    UpdateSponsorsConfig {
        config: SponsorsConfig,
    },
    UpsertSponsor {
        sponsor: Sponsor,
    },
    DeleteSponsor {
        id: String,
    },
    TriggerSponsorBanner {
        sponsor_id: Option<String>,
    },
    RecordSponsorImpression {
        sponsor_id: String,
        display_ms: u64,
    },

    // OBS & Security
    UpdateObs {
        obs: ObsConfig,
    },
    SetPin {
        pin: Option<String>,
    },

    // History
    Undo,
    Redo,
}

impl AppState {
    pub fn new(storage: Arc<Storage>, server_info: ServerInfo) -> Self {
        let initial = storage.load_match_state().unwrap_or_default();
        let (tx, _) = broadcast::channel(128);
        Self {
            match_state: RwLock::new(initial),
            undo_stack: RwLock::new(Vec::new()),
            redo_stack: RwLock::new(Vec::new()),
            tx,
            storage,
            server_info: RwLock::new(server_info),
        }
    }

    pub fn now_ms() -> i64 {
        chrono::Utc::now().timestamp_millis()
    }

    pub fn snapshot_message(&self) -> ServerMessage {
        let state = self.match_state.read().unwrap().clone();
        let can_undo = !self.undo_stack.read().unwrap().is_empty();
        let can_redo = !self.redo_stack.read().unwrap().is_empty();
        ServerMessage::FullState {
            state,
            server_time_ms: Self::now_ms(),
            can_undo,
            can_redo,
        }
    }

    fn push_undo(&self, prev: MatchState) {
        let mut undo = self.undo_stack.write().unwrap();
        undo.push(prev);
        if undo.len() > MAX_UNDO {
            undo.remove(0);
        }
        self.redo_stack.write().unwrap().clear();
    }

    fn persist_and_broadcast(&self) {
        let msg = self.snapshot_message();
        if let ServerMessage::FullState { ref state, .. } = msg {
            let _ = self.storage.save_match_state(state);
        }
        let _ = self.tx.send(msg);
    }

    fn broadcast_animation(&self, kind: &str, payload: serde_json::Value) {
        let _ = self.tx.send(ServerMessage::Animation {
            kind: kind.to_string(),
            payload,
        });
    }

    fn find_event_sponsor(state: &MatchState, binding: &str) -> Option<Sponsor> {
        if !state.sponsors.enabled {
            return None;
        }
        state
            .sponsors
            .sponsors
            .iter()
            .find(|s| s.active && s.event_bindings.iter().any(|b| b == binding))
            .cloned()
    }

    fn stream_elapsed_sec(state: &MatchState, now_ms: i64) -> u64 {
        state
            .meta
            .stream_started_epoch_ms
            .map(|start| ((now_ms - start).max(0) / 1000) as u64)
            .unwrap_or(0)
    }

    pub fn apply(&self, action: ClientAction) -> Result<MatchState, String> {
        let now = Self::now_ms();
        let mut obs_scene_to_switch: Option<(ObsConfig, String)> = None;
        let mut animation: Option<(String, serde_json::Value)> = None;

        match action {
            ClientAction::Undo => {
                let prev = self.undo_stack.write().unwrap().pop();
                if let Some(prev_state) = prev {
                    let mut current = self.match_state.write().unwrap();
                    let old = std::mem::replace(&mut *current, prev_state);
                    self.redo_stack.write().unwrap().push(old);
                    drop(current);
                    self.persist_and_broadcast();
                }
                return Ok(self.match_state.read().unwrap().clone());
            }
            ClientAction::Redo => {
                let next = self.redo_stack.write().unwrap().pop();
                if let Some(next_state) = next {
                    let mut current = self.match_state.write().unwrap();
                    let old = std::mem::replace(&mut *current, next_state);
                    self.undo_stack.write().unwrap().push(old);
                    drop(current);
                    self.persist_and_broadcast();
                }
                return Ok(self.match_state.read().unwrap().clone());
            }
            ClientAction::RecordSponsorImpression {
                sponsor_id,
                display_ms,
            } => {
                let mut s = self.match_state.write().unwrap();
                if let Some(sp) = s.sponsors.sponsors.iter_mut().find(|x| x.id == sponsor_id) {
                    sp.impressions += 1;
                    sp.total_display_ms += display_ms;
                    let _ = self.storage.save_match_state(&s);
                }
                return Ok(s.clone());
            }
            _ => {}
        }

        // Snapshot before mutation for Undo
        let prev_snapshot = self.match_state.read().unwrap().clone();
        let should_push_undo = !matches!(
            action,
            ClientAction::UpdateObs { .. } | ClientAction::SetPin { .. }
        );

        {
            let mut s = self.match_state.write().unwrap();

            match action {
                ClientAction::Goal {
                    team,
                    delta,
                    player_name,
                    player_number,
                    assist_name,
                    kind,
                    animate,
                } => {
                    let t = match team {
                        TeamSide::Home => &mut s.home,
                        TeamSide::Away => &mut s.away,
                    };
                    t.score = (t.score as i32 + delta).max(0) as u32;
                    let team_name = t.name.clone();
                    let team_short = t.short_name.clone();
                    let team_color = t.primary_color.clone();
                    let team_logo = t.logo_url.clone();

                    if delta > 0 {
                        let ev_kind = kind.unwrap_or(MatchEventKind::Goal);
                        let minute = s.clock.current_minute(now);
                        let p_name = player_name
                            .filter(|v| !v.trim().is_empty())
                            .unwrap_or_else(|| team_name.clone());
                        let ev = MatchEvent {
                            id: Uuid::new_v4().to_string(),
                            kind: ev_kind,
                            team,
                            minute,
                            period: s.period,
                            player_name: p_name.clone(),
                            player_number,
                            assist_name: assist_name.filter(|v| !v.trim().is_empty()),
                            player_out_name: None,
                            player_out_number: None,
                            timestamp_iso: chrono::Utc::now().to_rfc3339(),
                            stream_elapsed_sec: Self::stream_elapsed_sec(&s, now),
                        };
                        s.events.push(ev.clone());

                        if animate {
                            let sponsor = Self::find_event_sponsor(&s, "goal");
                            animation = Some((
                                "goal".to_string(),
                                json!({
                                    "event": ev,
                                    "team_name": team_name,
                                    "team_short": team_short,
                                    "team_color": team_color,
                                    "team_logo": team_logo,
                                    "sponsor": sponsor,
                                }),
                            ));
                        }
                    }
                }
                ClientAction::SwapTeams => {
                    let s_ref = &mut *s;
                    std::mem::swap(&mut s_ref.home, &mut s_ref.away);
                }
                ClientAction::NewMatch { preset } => {
                    let p = preset.unwrap_or(s.preset);
                    let keep_theme = s.theme.clone();
                    let keep_sponsors = s.sponsors.clone();
                    let keep_obs = s.obs.clone();
                    let keep_pin = s.pin.clone();
                    let keep_channel_logo = s.overlay.channel_logo_url.clone();
                    let mut fresh = MatchState::default();
                    fresh.preset = p;
                    fresh.clock = ClockState::for_preset(p);
                    fresh.overlay.show_fouls = matches!(p, MatchPreset::Futsal | MatchPreset::Society);
                    fresh.overlay.channel_logo_url = keep_channel_logo;
                    fresh.theme = keep_theme;
                    fresh.sponsors = keep_sponsors;
                    fresh.obs = keep_obs;
                    fresh.pin = keep_pin;
                    *s = fresh;
                }
                ClientAction::SetPreset { preset } => {
                    s.preset = preset;
                    s.clock = ClockState::for_preset(preset);
                    s.overlay.show_fouls = matches!(preset, MatchPreset::Futsal | MatchPreset::Society);
                }
                ClientAction::ClockStart => {
                    if !s.clock.running {
                        s.clock.running = true;
                        s.clock.started_at_epoch_ms = Some(now);
                    }
                }
                ClientAction::ClockPause => {
                    if s.clock.running {
                        s.clock.accumulated_ms = s.clock.elapsed_ms(now);
                        s.clock.running = false;
                        s.clock.started_at_epoch_ms = None;
                    }
                }
                ClientAction::ClockToggle => {
                    if s.clock.running {
                        s.clock.accumulated_ms = s.clock.elapsed_ms(now);
                        s.clock.running = false;
                        s.clock.started_at_epoch_ms = None;
                    } else {
                        s.clock.running = true;
                        s.clock.started_at_epoch_ms = Some(now);
                    }
                }
                ClientAction::ClockReset => {
                    s.clock.running = false;
                    s.clock.accumulated_ms = 0;
                    s.clock.started_at_epoch_ms = None;
                    s.clock.added_time_min = 0;
                    s.clock.show_added_time = false;
                }
                ClientAction::ClockAdjust { delta_ms } => {
                    let current_elapsed = s.clock.elapsed_ms(now);
                    s.clock.accumulated_ms = (current_elapsed + delta_ms).max(0);
                    if s.clock.running {
                        s.clock.started_at_epoch_ms = Some(now);
                    }
                }
                ClientAction::ClockSet { ms } => {
                    s.clock.accumulated_ms = ms.max(0);
                    if s.clock.running {
                        s.clock.started_at_epoch_ms = Some(now);
                    }
                }
                ClientAction::SetAddedTime { minutes, show } => {
                    let newly_shown = show && !s.clock.show_added_time && minutes > 0;
                    s.clock.added_time_min = minutes;
                    s.clock.show_added_time = show;
                    if newly_shown {
                        let sponsor = Self::find_event_sponsor(&s, "added_time");
                        animation = Some((
                            "added_time".to_string(),
                            json!({ "minutes": minutes, "sponsor": sponsor }),
                        ));
                    }
                }
                ClientAction::SetPeriod { period } => {
                    s.period = period;
                    // Auto-position clock on period transition for convenience
                    match period {
                        MatchPeriod::SecondHalf if s.clock.direction == ClockDirection::Up => {
                            let cur = s.clock.elapsed_ms(now);
                            if cur < s.clock.period_duration_ms {
                                s.clock.accumulated_ms = s.clock.period_duration_ms;
                                if s.clock.running {
                                    s.clock.started_at_epoch_ms = Some(now);
                                }
                            }
                            s.clock.show_added_time = false;
                            s.clock.added_time_min = 0;
                        }
                        MatchPeriod::SecondHalf if s.clock.direction == ClockDirection::Down => {
                            s.clock.accumulated_ms = 0;
                            s.clock.running = false;
                            s.clock.started_at_epoch_ms = None;
                            s.home.fouls = 0;
                            s.away.fouls = 0;
                        }
                        MatchPeriod::HalfTime | MatchPeriod::FullTime => {
                            if s.clock.running {
                                s.clock.accumulated_ms = s.clock.elapsed_ms(now);
                                s.clock.running = false;
                                s.clock.started_at_epoch_ms = None;
                            }
                        }
                        MatchPeriod::Penalties => {
                            if s.clock.running {
                                s.clock.accumulated_ms = s.clock.elapsed_ms(now);
                                s.clock.running = false;
                                s.clock.started_at_epoch_ms = None;
                            }
                            s.overlay.penalties_visible = true;
                        }
                        _ => {}
                    }

                    if s.obs.enabled && s.obs.auto_switch_scenes {
                        let scene = match period {
                            MatchPeriod::PreMatch => s.obs.scene_prematch.clone(),
                            MatchPeriod::FirstHalf
                            | MatchPeriod::SecondHalf
                            | MatchPeriod::ExtraFirst
                            | MatchPeriod::ExtraSecond
                            | MatchPeriod::Penalties => s.obs.scene_live.clone(),
                            MatchPeriod::HalfTime => s.obs.scene_halftime.clone(),
                            MatchPeriod::FullTime => s.obs.scene_fulltime.clone(),
                        };
                        if !scene.trim().is_empty() {
                            obs_scene_to_switch = Some((s.obs.clone(), scene));
                        }
                    }
                }
                ClientAction::RecordCard {
                    team,
                    kind,
                    player_name,
                    player_number,
                } => {
                    let t = match team {
                        TeamSide::Home => &mut s.home,
                        TeamSide::Away => &mut s.away,
                    };
                    if matches!(kind, MatchEventKind::RedCard | MatchEventKind::SecondYellow) {
                        t.red_cards += 1;
                    }
                    let team_name = t.name.clone();
                    let team_color = t.primary_color.clone();
                    let team_logo = t.logo_url.clone();
                    let ev = MatchEvent {
                        id: Uuid::new_v4().to_string(),
                        kind,
                        team,
                        minute: s.clock.current_minute(now),
                        period: s.period,
                        player_name,
                        player_number,
                        assist_name: None,
                        player_out_name: None,
                        player_out_number: None,
                        timestamp_iso: chrono::Utc::now().to_rfc3339(),
                        stream_elapsed_sec: Self::stream_elapsed_sec(&s, now),
                    };
                    s.events.push(ev.clone());
                    animation = Some((
                        "card".to_string(),
                        json!({
                            "event": ev,
                            "team_name": team_name,
                            "team_color": team_color,
                            "team_logo": team_logo,
                        }),
                    ));
                }
                ClientAction::RecordSubstitution {
                    team,
                    player_in_name,
                    player_in_number,
                    player_out_name,
                    player_out_number,
                } => {
                    let t = match team {
                        TeamSide::Home => &s.home,
                        TeamSide::Away => &s.away,
                    };
                    let team_name = t.name.clone();
                    let team_color = t.primary_color.clone();
                    let team_logo = t.logo_url.clone();
                    let ev = MatchEvent {
                        id: Uuid::new_v4().to_string(),
                        kind: MatchEventKind::Substitution,
                        team,
                        minute: s.clock.current_minute(now),
                        period: s.period,
                        player_name: player_in_name,
                        player_number: player_in_number,
                        assist_name: None,
                        player_out_name: Some(player_out_name),
                        player_out_number,
                        timestamp_iso: chrono::Utc::now().to_rfc3339(),
                        stream_elapsed_sec: Self::stream_elapsed_sec(&s, now),
                    };
                    s.events.push(ev.clone());
                    let sponsor = Self::find_event_sponsor(&s, "substitution");
                    animation = Some((
                        "substitution".to_string(),
                        json!({
                            "event": ev,
                            "team_name": team_name,
                            "team_color": team_color,
                            "team_logo": team_logo,
                            "sponsor": sponsor,
                        }),
                    ));
                }
                ClientAction::DeleteEvent { event_id } => {
                    s.events.retain(|e| e.id != event_id);
                }
                ClientAction::SetFouls { team, delta } => {
                    match team {
                        TeamSide::Home => {
                            s.home.fouls = (s.home.fouls as i32 + delta).max(0) as u32;
                            s.stats.home_fouls = s.home.fouls;
                        }
                        TeamSide::Away => {
                            s.away.fouls = (s.away.fouls as i32 + delta).max(0) as u32;
                            s.stats.away_fouls = s.away.fouls;
                        }
                    }
                }
                ClientAction::SetRedCards { team, delta } => {
                    let t = match team {
                        TeamSide::Home => &mut s.home,
                        TeamSide::Away => &mut s.away,
                    };
                    t.red_cards = (t.red_cards as i32 + delta).max(0) as u32;
                }
                ClientAction::PenaltySet { team, index, kick } => {
                    let vec = match team {
                        TeamSide::Home => &mut s.penalties.home,
                        TeamSide::Away => &mut s.penalties.away,
                    };
                    if index >= vec.len() {
                        vec.resize(index + 1, PenaltyKick::Pending);
                    }
                    vec[index] = kick;
                }
                ClientAction::PenaltyAddRound => {
                    s.penalties.home.push(PenaltyKick::Pending);
                    s.penalties.away.push(PenaltyKick::Pending);
                }
                ClientAction::PenaltyReset => {
                    s.penalties = PenaltyShootout::default();
                }
                ClientAction::UpdateTeam { team, data } => match team {
                    TeamSide::Home => s.home = data,
                    TeamSide::Away => s.away = data,
                },
                ClientAction::UpdateMeta { meta } => {
                    s.meta = meta;
                }
                ClientAction::UpdateStats { stats } => {
                    s.stats = stats;
                }
                ClientAction::AdjustStat { field, delta } => {
                    let bump = |val: &mut u32, d: i32| {
                        *val = (*val as i32 + d).max(0) as u32;
                    };
                    match field.as_str() {
                        "home_possession" => {
                            s.stats.home_possession =
                                (s.stats.home_possession as i32 + delta).clamp(0, 100) as u8;
                        }
                        "home_shots" => bump(&mut s.stats.home_shots, delta),
                        "away_shots" => bump(&mut s.stats.away_shots, delta),
                        "home_shots_on_target" => bump(&mut s.stats.home_shots_on_target, delta),
                        "away_shots_on_target" => bump(&mut s.stats.away_shots_on_target, delta),
                        "home_corners" => bump(&mut s.stats.home_corners, delta),
                        "away_corners" => bump(&mut s.stats.away_corners, delta),
                        "home_fouls" => {
                            bump(&mut s.stats.home_fouls, delta);
                            s.home.fouls = s.stats.home_fouls;
                        }
                        "away_fouls" => {
                            bump(&mut s.stats.away_fouls, delta);
                            s.away.fouls = s.stats.away_fouls;
                        }
                        "home_offsides" => bump(&mut s.stats.home_offsides, delta),
                        "away_offsides" => bump(&mut s.stats.away_offsides, delta),
                        "home_saves" => bump(&mut s.stats.home_saves, delta),
                        "away_saves" => bump(&mut s.stats.away_saves, delta),
                        _ => {}
                    }
                }
                ClientAction::UpdateOverlay { overlay } => {
                    s.overlay = overlay;
                }
                ClientAction::UpdateTheme { theme } => {
                    s.theme = theme;
                }
                ClientAction::TriggerVar {
                    active,
                    status,
                    reason,
                } => {
                    s.overlay.var_state = VarState {
                        active,
                        status,
                        reason,
                    };
                }
                ClientAction::UpdateSponsorsConfig { config } => {
                    s.sponsors = config;
                }
                ClientAction::UpsertSponsor { mut sponsor } => {
                    if sponsor.id.trim().is_empty() {
                        sponsor.id = Uuid::new_v4().to_string();
                    }
                    if let Some(existing) = s
                        .sponsors
                        .sponsors
                        .iter_mut()
                        .find(|x| x.id == sponsor.id)
                    {
                        sponsor.impressions = existing.impressions;
                        sponsor.total_display_ms = existing.total_display_ms;
                        *existing = sponsor;
                    } else {
                        s.sponsors.sponsors.push(sponsor);
                    }
                    s.sponsors.sponsors.sort_by_key(|x| x.order);
                }
                ClientAction::DeleteSponsor { id } => {
                    s.sponsors.sponsors.retain(|x| x.id != id);
                    if s.sponsors.active_banner_sponsor_id.as_deref() == Some(id.as_str()) {
                        s.sponsors.active_banner_sponsor_id = None;
                    }
                }
                ClientAction::TriggerSponsorBanner { sponsor_id } => {
                    s.sponsors.active_banner_sponsor_id = sponsor_id.clone();
                    if let Some(id) = sponsor_id {
                        if let Some(sp) = s.sponsors.sponsors.iter_mut().find(|x| x.id == id) {
                            sp.impressions += 1;
                            sp.total_display_ms += (sp.duration_sec as u64) * 1000;
                        }
                    }
                }
                ClientAction::UpdateObs { obs } => {
                    s.obs = obs;
                }
                ClientAction::SetPin { pin } => {
                    let clean = pin.and_then(|p| {
                        let t = p.trim().to_string();
                        if t.is_empty() { None } else { Some(t) }
                    });
                    s.pin = clean.clone();
                    if let Ok(mut info) = self.server_info.write() {
                        info.pin_enabled = clean.is_some();
                    }
                }
                ClientAction::Undo
                | ClientAction::Redo
                | ClientAction::RecordSponsorImpression { .. } => unreachable!(),
            }
        }

        if should_push_undo {
            self.push_undo(prev_snapshot);
        }

        self.persist_and_broadcast();

        if let Some((kind, payload)) = animation {
            self.broadcast_animation(&kind, payload);
        }

        if let Some((obs_cfg, scene)) = obs_scene_to_switch {
            tokio::spawn(async move {
                let _ = obs::switch_scene(&obs_cfg, &scene).await;
            });
        }

        Ok(self.match_state.read().unwrap().clone())
    }

    pub fn export_summary_markdown(&self) -> String {
        let s = self.match_state.read().unwrap();
        let mut out = String::new();
        out.push_str(&format!(
            "# {} {} x {} {}\n\n",
            s.home.name, s.home.score, s.away.score, s.away.name
        ));
        out.push_str(&format!(
            "- **Competição:** {} ({})\n- **Local:** {}\n- **Data:** {}\n- **Status:** {}\n\n",
            s.meta.competition,
            s.meta.round,
            s.meta.stadium,
            s.meta.date_label,
            s.period.label()
        ));

        out.push_str("## Eventos da Partida\n");
        if s.events.is_empty() {
            out.push_str("- Nenhum evento registrado.\n");
        } else {
            for ev in &s.events {
                let team_name = match ev.team {
                    TeamSide::Home => &s.home.short_name,
                    TeamSide::Away => &s.away.short_name,
                };
                let label = match ev.kind {
                    MatchEventKind::Goal => "⚽ Gol",
                    MatchEventKind::OwnGoal => "⚽ Gol Contra",
                    MatchEventKind::PenaltyGoal => "⚽ Gol (Pênalti)",
                    MatchEventKind::YellowCard => "🟨 Cartão Amarelo",
                    MatchEventKind::SecondYellow => "🟨🟥 2º Amarelo / Vermelho",
                    MatchEventKind::RedCard => "🟥 Cartão Vermelho",
                    MatchEventKind::Substitution => "🔄 Substituição",
                };
                if ev.kind == MatchEventKind::Substitution {
                    out.push_str(&format!(
                        "- **{}'** [{}] {}: Entra {} / Sai {}\n",
                        ev.minute,
                        team_name,
                        label,
                        ev.player_name,
                        ev.player_out_name.as_deref().unwrap_or("-")
                    ));
                } else {
                    out.push_str(&format!(
                        "- **{}'** [{}] {}: {}\n",
                        ev.minute, team_name, label, ev.player_name
                    ));
                }
            }
        }

        out.push_str("\n## Estatísticas\n");
        out.push_str(&format!(
            "- Posse de bola: {}% x {}%\n",
            s.stats.home_possession,
            100u8.saturating_sub(s.stats.home_possession)
        ));
        out.push_str(&format!(
            "- Chutes (no gol): {} ({}) x {} ({})\n",
            s.stats.home_shots,
            s.stats.home_shots_on_target,
            s.stats.away_shots,
            s.stats.away_shots_on_target
        ));
        out.push_str(&format!(
            "- Escanteios: {} x {}\n- Faltas: {} x {}\n- Impedimentos: {} x {}\n",
            s.stats.home_corners,
            s.stats.away_corners,
            s.stats.home_fouls,
            s.stats.away_fouls,
            s.stats.home_offsides,
            s.stats.away_offsides
        ));

        if !s.sponsors.sponsors.is_empty() {
            out.push_str("\n## Relatório de Patrocinadores\n");
            for sp in &s.sponsors.sponsors {
                let secs = sp.total_display_ms / 1000;
                out.push_str(&format!(
                    "- **{}**: {} exibições (~{}m {:02}s em tela)\n",
                    sp.name,
                    sp.impressions,
                    secs / 60,
                    secs % 60
                ));
            }
        }

        out
    }

    pub fn export_youtube_chapters(&self) -> String {
        let s = self.match_state.read().unwrap();
        let mut lines = vec!["00:00 Início da Transmissão".to_string()];
        for ev in &s.events {
            let total = ev.stream_elapsed_sec;
            let h = total / 3600;
            let m = (total % 3600) / 60;
            let sec = total % 60;
            let ts = if h > 0 {
                format!("{h:02}:{m:02}:{sec:02}")
            } else {
                format!("{m:02}:{sec:02}")
            };
            let team = match ev.team {
                TeamSide::Home => &s.home.short_name,
                TeamSide::Away => &s.away.short_name,
            };
            let desc = match ev.kind {
                MatchEventKind::Goal | MatchEventKind::PenaltyGoal => {
                    format!("Gol {} - {} ({}')", team, ev.player_name, ev.minute)
                }
                MatchEventKind::OwnGoal => {
                    format!("Gol Contra {} - {} ({}')", team, ev.player_name, ev.minute)
                }
                MatchEventKind::RedCard | MatchEventKind::SecondYellow => {
                    format!("Cartão Vermelho {} - {} ({}')", team, ev.player_name, ev.minute)
                }
                MatchEventKind::YellowCard => {
                    format!("Cartão Amarelo {} - {} ({}')", team, ev.player_name, ev.minute)
                }
                MatchEventKind::Substitution => {
                    format!("Substituição {} - Entra {} ({}')", team, ev.player_name, ev.minute)
                }
            };
            lines.push(format!("{ts} {desc}"));
        }
        lines.join("\n")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_state() -> AppState {
        let dir = std::env::temp_dir().join(format!("futplacar_test_{}", Uuid::new_v4()));
        let storage = Arc::new(Storage::open(&dir).unwrap());
        let info = ServerInfo {
            port: 8080,
            mdns_host: "futplacar.local".into(),
            mdns_active: false,
            local_ip: "127.0.0.1".into(),
            overlay_url: "http://futplacar.local:8080/overlay".into(),
            overlay_ip_url: "http://127.0.0.1:8080/overlay".into(),
            control_url: "http://futplacar.local:8080/control".into(),
            control_ip_url: "http://127.0.0.1:8080/control".into(),
            pin_enabled: false,
        };
        AppState::new(storage, info)
    }

    #[test]
    fn goal_and_undo_redo_work() {
        let st = test_state();
        st.apply(ClientAction::Goal {
            team: TeamSide::Home,
            delta: 1,
            player_name: Some("Gabriel".into()),
            player_number: Some(9),
            assist_name: None,
            kind: None,
            animate: true,
        })
        .unwrap();
        assert_eq!(st.match_state.read().unwrap().home.score, 1);
        assert_eq!(st.match_state.read().unwrap().events.len(), 1);

        st.apply(ClientAction::Undo).unwrap();
        assert_eq!(st.match_state.read().unwrap().home.score, 0);

        st.apply(ClientAction::Redo).unwrap();
        assert_eq!(st.match_state.read().unwrap().home.score, 1);
    }

    #[test]
    fn clock_timestamp_math_is_drift_free() {
        let mut clock = ClockState::for_preset(MatchPreset::Campo);
        clock.running = true;
        clock.started_at_epoch_ms = Some(10_000);
        clock.accumulated_ms = 60_000;
        assert_eq!(clock.elapsed_ms(25_000), 75_000);
        assert_eq!(clock.current_minute(25_000), 2);
    }

    #[test]
    fn futsal_preset_switches_to_countdown_and_fouls() {
        let st = test_state();
        st.apply(ClientAction::SetPreset {
            preset: MatchPreset::Futsal,
        })
        .unwrap();
        let s = st.match_state.read().unwrap();
        assert_eq!(s.clock.direction, ClockDirection::Down);
        assert_eq!(s.clock.period_duration_ms, 20 * 60 * 1000);
        assert!(s.overlay.show_fouls);
    }

    #[test]
    fn sponsor_upsert_and_impression_tracking() {
        let st = test_state();
        st.apply(ClientAction::UpsertSponsor {
            sponsor: Sponsor {
                id: "sp1".into(),
                name: "Padaria Central".into(),
                logo_url: "/uploads/p.png".into(),
                tagline: Some("Oferecimento".into()),
                qr_url: Some("https://example.com".into()),
                tier: SponsorTier::Master,
                bg_mode: SponsorBgMode::Light,
                duration_sec: 10,
                active: true,
                order: 1,
                event_bindings: vec!["goal".into()],
                impressions: 0,
                total_display_ms: 0,
            },
        })
        .unwrap();
        st.apply(ClientAction::RecordSponsorImpression {
            sponsor_id: "sp1".into(),
            display_ms: 10_000,
        })
        .unwrap();
        let s = st.match_state.read().unwrap();
        assert_eq!(s.sponsors.sponsors.len(), 1);
        assert_eq!(s.sponsors.sponsors[0].impressions, 1);
        assert_eq!(s.sponsors.sponsors[0].total_display_ms, 10_000);
    }
}
