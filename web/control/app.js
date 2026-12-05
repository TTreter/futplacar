let state = null;
let serverInfo = null;
let serverOffsetMs = 0;
let savedTeams = [];
let pinCode = localStorage.getItem('futplacar_pin') || '';

const $ = (id) => document.getElementById(id);

function showToast(msg, isError = false) {
  const c = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${isError ? 'err' : ''}`;
  el.textContent = msg;
  c.appendChild(el);
  setTimeout(() => el.remove(), 2800);
}

function authHeaders(extra = {}) {
  const h = { ...extra };
  if (pinCode) h['X-FutPlacar-Pin'] = pinCode;
  return h;
}

async function sendAction(payload, toastMsg = null) {
  const res = await fetch('/api/action', {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  if (res.status === 401) {
    $('pin-bar').classList.remove('hidden');
    showToast('PIN necessário para esta ação', true);
    return null;
  }
  $('pin-bar').classList.add('hidden');
  if (toastMsg) showToast(toastMsg);
  return res.json();
}

window.sendAction = sendAction;

window.quickGoal = (team, delta) => {
  const label = delta > 0 ? `Gol registrado (${team === 'home' ? state.home.short_name : state.away.short_name})` : 'Placar ajustado';
  sendAction({ action: 'goal', team, delta, animate: delta > 0 }, label);
};

window.triggerVar = (active, status) => {
  sendAction(
    { action: 'trigger_var', active, status, reason: $('var-reason').value || 'Revisão' },
    active ? `VAR: ${status}` : 'VAR ocultado'
  );
};

async function uploadFile(file) {
  const fd = new FormData();
  fd.append('file', file);
  const res = await fetch('/api/upload', { method: 'POST', headers: authHeaders(), body: fd });
  if (!res.ok) {
    showToast('Falha no upload da imagem', true);
    throw new Error('Falha no upload');
  }
  const data = await res.json();
  showToast('Imagem enviada com sucesso');
  return data.url;
}

// Main Tabs
document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    $(`tab-${btn.dataset.tab}`).classList.add('active');
  });
});

// Sub-tabs (Cartão / Substituição)
document.querySelectorAll('.subtab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.subtab').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.subpanel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    $(`subtab-${btn.dataset.subtab}`).classList.add('active');
  });
});

// PGM Live Preview Drawer
function resizePgmIframe() {
  const vp = document.querySelector('.pgm-viewport');
  const iframe = $('pgm-iframe');
  if (!vp || !iframe || $('pgm-drawer').classList.contains('hidden')) return;
  const scale = vp.clientWidth / 1920;
  iframe.style.transform = `scale(${scale})`;
}

function closePgmDrawer() {
  $('pgm-drawer').classList.add('hidden');
  const iframe = $('pgm-iframe');
  if (iframe) iframe.src = 'about:blank';
}

$('btn-pgm-toggle').onclick = () => {
  const drawer = $('pgm-drawer');
  const opening = drawer.classList.contains('hidden');
  if (opening) {
    drawer.classList.remove('hidden');
    $('pgm-iframe').src = '/overlay';
    setTimeout(resizePgmIframe, 20);
  } else {
    closePgmDrawer();
  }
};
$('btn-pgm-close').onclick = closePgmDrawer;
window.addEventListener('resize', resizePgmIframe);

// Lightweight clock loop (only mutates DOM when mm:ss changes)
let lastClockTxt = '';
function formatClock(clock) {
  const now = Date.now() + serverOffsetMs;
  const live = clock.running && clock.started_at_epoch_ms ? Math.max(0, now - clock.started_at_epoch_ms) : 0;
  const elapsed = Math.max(0, (clock.accumulated_ms || 0) + live);
  const displayMs = clock.direction === 'down' ? Math.max(0, (clock.period_duration_ms || 0) - elapsed) : elapsed;
  const sec = Math.floor(displayMs / 1000);
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}

function updateClockDisplay() {
  if (!state || !state.clock) return;
  const txt = formatClock(state.clock);
  if (txt === lastClockTxt) return;
  lastClockTxt = txt;
  $('ctrl-clock').textContent = txt;
  const dc = $('dock-clock');
  if (dc) dc.textContent = txt;
}
setInterval(updateClockDisplay, 250);

// Smart player list filtering + clickable 1-click chips + auto-fill shirt number
function updateFilteredPlayerLists() {
  if (!state) return;
  const fill = (teamSelectId, datalistId, chipsId, nameInputId, numInputId) => {
    const side = $(teamSelectId).value;
    const players = (state[side] && state[side].players) || [];
    $(datalistId).innerHTML = players
      .map((p) => `<option value="${escapeHtml(p.name)}">#${p.number} (${escapeHtml(p.position)})</option>`)
      .join('');
    if (chipsId && $(chipsId)) {
      const wrap = $(chipsId);
      wrap.innerHTML = '';
      players.slice(0, 11).forEach((p) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'p-chip';
        btn.innerHTML = `<b>#${p.number}</b>${escapeHtml(p.name.split(' ')[0])}`;
        btn.title = `${p.name} (${p.position})`;
        btn.onclick = () => {
          $(nameInputId).value = p.name;
          $(numInputId).value = p.number;
        };
        wrap.appendChild(btn);
      });
    }
  };
  fill('ev-goal-team', 'goal-players-list', 'goal-player-chips', 'ev-goal-player', 'ev-goal-num');
  fill('ev-card-team', 'card-players-list', 'card-player-chips', 'ev-card-player', 'ev-card-num');
  fill('ev-sub-team', 'sub-players-list', null, null, null);
}

function bindPlayerAutoNumber(teamSelectId, nameInputId, numInputId) {
  $(nameInputId).addEventListener('input', () => {
    if (!state) return;
    const side = $(teamSelectId).value;
    const val = $(nameInputId).value.trim().toLowerCase();
    const match = ((state[side] && state[side].players) || []).find((p) => p.name.toLowerCase() === val);
    if (match) $(numInputId).value = match.number;
  });
}

['ev-goal-team', 'ev-card-team', 'ev-sub-team'].forEach((id) => {
  $(id).addEventListener('change', updateFilteredPlayerLists);
});
bindPlayerAutoNumber('ev-goal-team', 'ev-goal-player', 'ev-goal-num');
bindPlayerAutoNumber('ev-card-team', 'ev-card-player', 'ev-card-num');
bindPlayerAutoNumber('ev-sub-team', 'ev-sub-in', 'ev-sub-in-num');
bindPlayerAutoNumber('ev-sub-team', 'ev-sub-out', 'ev-sub-out-num');

// On-Air quick-dismiss pills in topbar
function renderOnAirPills() {
  const pills = [];
  const ov = state.overlay;
  if (ov.var_state && ov.var_state.active) {
    pills.push({ label: 'VAR', click: () => triggerVar(false, 'checking') });
  }
  if (ov.lower_third && ov.lower_third.visible) {
    pills.push({
      label: 'TARJA',
      click: () => sendAction({ action: 'update_overlay', overlay: { ...ov, lower_third: { ...ov.lower_third, visible: false } } }, 'Tarja ocultada'),
    });
  }
  if (state.sponsors.active_banner_sponsor_id) {
    pills.push({
      label: 'BANNER',
      click: () => sendAction({ action: 'trigger_sponsor_banner', sponsor_id: null }, 'Banner ocultado'),
    });
  }
  const toggles = [
    ['matchup_visible', 'PRÉ-JOGO'],
    ['lineups_visible', 'ESCALAÇÕES'],
    ['stats_visible', 'ESTATÍSTICAS'],
    ['halftime_visible', 'INTERVALO'],
    ['penalties_visible', 'PÊNALTIS'],
    ['ticker_visible', 'TICKER'],
  ];
  for (const [key, label] of toggles) {
    if (ov[key]) {
      pills.push({
        label,
        click: () => sendAction({ action: 'update_overlay', overlay: { ...ov, [key]: false } }, `${label} ocultado`),
      });
    }
  }

  const container = $('on-air-pills');
  container.innerHTML = '';
  pills.forEach((p) => {
    const btn = document.createElement('button');
    btn.className = 'air-pill';
    btn.title = `No ar: clique para ocultar ${p.label}`;
    btn.innerHTML = `<span class="air-dot"></span>${p.label} ×`;
    btn.onclick = p.click;
    container.appendChild(btn);
  });
}

// Render all control views from state
function renderAll(canUndo, canRedo) {
  if (!state) return;

  $('preset-badge').textContent = state.preset.toUpperCase();
  $('preset-select').value = state.preset;
  $('btn-undo').disabled = !canUndo;
  $('btn-redo').disabled = !canRedo;

  renderOnAirPills();

  // Scoreboard + team colors & logos
  $('home-team-box').style.borderTopColor = state.home.primary_color;
  $('away-team-box').style.borderTopColor = state.away.primary_color;
  $('ctrl-home-name').textContent = `${state.home.name} (${state.home.short_name})`;
  $('ctrl-away-name').textContent = `${state.away.name} (${state.away.short_name})`;

  if (state.home.logo_url) {
    $('ctrl-home-logo').src = state.home.logo_url;
    $('ctrl-home-logo').classList.remove('hidden');
  } else {
    $('ctrl-home-logo').classList.add('hidden');
  }
  if (state.away.logo_url) {
    $('ctrl-away-logo').src = state.away.logo_url;
    $('ctrl-away-logo').classList.remove('hidden');
  } else {
    $('ctrl-away-logo').classList.add('hidden');
  }

  $('ctrl-home-score').textContent = state.home.score;
  $('ctrl-away-score').textContent = state.away.score;
  $('ctrl-home-fouls').textContent = state.home.fouls;
  $('ctrl-away-fouls').textContent = state.away.fouls;
  $('ctrl-home-red').textContent = state.home.red_cards;
  $('ctrl-away-red').textContent = state.away.red_cards;

  // Clock running visual feedback
  const isRunning = !!state.clock.running;
  const toggleBtn = $('btn-clock-toggle');
  const nextRunningAttr = isRunning ? '1' : '0';
  if (toggleBtn.dataset.running !== nextRunningAttr) {
    toggleBtn.dataset.running = nextRunningAttr;
    toggleBtn.innerHTML = isRunning
      ? '<i data-lucide="pause"></i> Pausar <kbd>Espaço</kbd>'
      : '<i data-lucide="play"></i> Iniciar <kbd>Espaço</kbd>';
    const dockBtn = $('dock-clock-toggle');
    if (dockBtn) {
      dockBtn.innerHTML = isRunning
        ? '<i data-lucide="pause"></i> Pausar <kbd>Espaço</kbd>'
        : '<i data-lucide="play"></i> Iniciar <kbd>Espaço</kbd>';
      dockBtn.classList.toggle('btn-warn', isRunning);
      dockBtn.classList.toggle('btn-accent', !isRunning);
    }
    if (window.lucide) lucide.createIcons({ attrs: { width: 15, height: 15 } });
  }
  toggleBtn.classList.toggle('btn-warn', isRunning);
  toggleBtn.classList.toggle('btn-accent', !isRunning);
  $('ctrl-clock').classList.toggle('running', isRunning);
  if ($('dock-clock')) $('dock-clock').classList.toggle('running', isRunning);
  $('clock-status-pill').textContent = isRunning ? 'RODANDO' : 'PAUSADO';
  $('clock-status-pill').classList.toggle('running', isRunning);
  $('added-min').value = state.clock.added_time_min;

  // Quick Dock sync
  $('dock-home-dot').style.background = state.home.primary_color;
  $('dock-away-dot').style.background = state.away.primary_color;
  $('dock-home-code').textContent = state.home.short_name;
  $('dock-away-code').textContent = state.away.short_name;
  $('dock-home-score').textContent = state.home.score;
  $('dock-away-score').textContent = state.away.score;
  const sbDockBtn = $('dock-scorebug-toggle');
  const sbOn = !!state.overlay.scorebug_visible;
  sbDockBtn.classList.toggle('btn-accent', sbOn);
  sbDockBtn.textContent = sbOn ? 'Placar: NO AR' : 'Placar: OCULTO';

  document.querySelectorAll('#periods-grid button').forEach((b) => {
    b.classList.toggle('active', b.dataset.period === state.period);
  });

  updateFilteredPlayerLists();

  // Penalties control
  const cycleKick = (k) => (k === 'pending' ? 'scored' : k === 'scored' ? 'missed' : 'pending');
  const renderPenRow = (side, code, kicks) => `
    <div class="pen-ctrl-row">
      <strong style="width:44px;font-size:13px">${escapeHtml(code)}</strong>
      ${kicks.map((k, i) => `<button class="pen-btn ${k}" title="Clique para alternar" onclick="sendAction({action:'penalty_set',team:'${side}',index:${i},kick:'${cycleKick(k)}'})"></button>`).join('')}
    </div>
  `;
  $('penalties-ctrl').innerHTML =
    renderPenRow('home', state.home.short_name, state.penalties.home || []) +
    renderPenRow('away', state.away.short_name, state.penalties.away || []);

  // Events list
  $('events-list').innerHTML = (state.events || []).slice().reverse().map((e) => {
    const tName = e.team === 'home' ? state.home.short_name : state.away.short_name;
    const desc = e.kind === 'substitution'
      ? `Substituição: Entra ${escapeHtml(e.player_name)} / Sai ${escapeHtml(e.player_out_name || '-')}`
      : `${eventLabel(e.kind)}: ${escapeHtml(e.player_name)}`;
    return `
      <div class="list-item">
        <span><strong>${e.minute}'</strong> [${escapeHtml(tName)}] ${desc}</span>
        <button class="btn btn-xs btn-danger" onclick="sendAction({action:'delete_event',event_id:'${e.id}'}, 'Evento removido')">×</button>
      </div>
    `;
  }).join('') || '<div class="muted">Nenhum evento registrado ainda.</div>';

  // Graphics toggles
  $('ov-scorebug').checked = state.overlay.scorebug_visible;
  $('ov-fouls').checked = state.overlay.show_fouls;
  $('ov-penalties').checked = state.overlay.penalties_visible;
  $('ov-matchup').checked = state.overlay.matchup_visible;
  $('ov-lineups').checked = state.overlay.lineups_visible;
  $('ov-stats').checked = state.overlay.stats_visible;
  $('ov-halftime').checked = state.overlay.halftime_visible;
  $('ov-ticker').checked = state.overlay.ticker_visible;
  if (document.activeElement !== $('ov-ticker-text')) {
    $('ov-ticker-text').value = state.overlay.ticker_text || '';
  }

  // Stats controls
  const st = state.stats;
  const statDefs = [
    ['Posse Casa (%)', 'home_possession', `${st.home_possession}% / ${100 - st.home_possession}%`, 5],
    ['Finalizações Casa', 'home_shots', st.home_shots, 1],
    ['Finalizações Visit.', 'away_shots', st.away_shots, 1],
    ['No Gol Casa', 'home_shots_on_target', st.home_shots_on_target, 1],
    ['No Gol Visit.', 'away_shots_on_target', st.away_shots_on_target, 1],
    ['Escanteios Casa', 'home_corners', st.home_corners, 1],
    ['Escanteios Visit.', 'away_corners', st.away_corners, 1],
    ['Faltas Casa', 'home_fouls', st.home_fouls, 1],
    ['Faltas Visit.', 'away_fouls', st.away_fouls, 1],
    ['Impedimentos Casa', 'home_offsides', st.home_offsides, 1],
    ['Impedimentos Visit.', 'away_offsides', st.away_offsides, 1],
  ];
  $('stats-ctrl').innerHTML = statDefs.map(([lbl, field, val, step]) => `
    <div class="stat-ctrl-row">
      <span>${lbl}</span>
      <div class="row">
        <button class="btn btn-xs" onclick="sendAction({action:'adjust_stat',field:'${field}',delta:-${step}})">-</button>
        <strong style="min-width:44px;text-align:center">${val}</strong>
        <button class="btn btn-xs" onclick="sendAction({action:'adjust_stat',field:'${field}',delta:${step}})">+</button>
      </div>
    </div>
  `).join('');

  // Team forms
  if (!document.activeElement || !document.activeElement.closest('#tab-teams')) {
    renderTeamForm('home', state.home);
    renderTeamForm('away', state.away);
    $('meta-comp').value = state.meta.competition || '';
    $('meta-round').value = state.meta.round || '';
    $('meta-stadium').value = state.meta.stadium || '';
    $('meta-date').value = state.meta.date_label || '';
    $('meta-referee').value = state.meta.referee || '';
  }

  // Sponsors
  $('sp-enabled').checked = state.sponsors.enabled;
  $('sp-in-scorebug').checked = state.sponsors.show_in_scorebug;
  $('sp-corner-bug').checked = state.sponsors.show_corner_bug;
  renderSponsorsList();

  // Theme & OBS
  if (!document.activeElement || !document.activeElement.closest('#tab-config')) {
    $('cfg-theme').value = state.theme.theme || 'broadcast';
    $('cfg-pos').value = state.theme.position || 'top-left';
    $('cfg-scale').value = state.theme.scale || 1.0;
    $('cfg-scale-val').textContent = Number(state.theme.scale || 1).toFixed(2);
    $('cfg-margin').value = state.theme.safe_margin_px ?? 36;
    $('cfg-sound').checked = !!state.theme.sound_enabled;
    $('cfg-css').value = state.theme.custom_css || '';

    $('obs-enabled').checked = state.obs.enabled;
    $('obs-auto').checked = state.obs.auto_switch_scenes;
    $('obs-host').value = state.obs.host || '127.0.0.1';
    $('obs-port').value = state.obs.port || 4455;
    $('obs-pass').value = state.obs.password || '';
    $('obs-sc-pre').value = state.obs.scene_prematch || '';
    $('obs-sc-live').value = state.obs.scene_live || '';
    $('obs-sc-half').value = state.obs.scene_halftime || '';
    $('obs-sc-full').value = state.obs.scene_fulltime || '';
  }
}

function renderTeamForm(side, t) {
  const el = $(`team-form-${side}`);
  const playersText = (t.players || []).map((p) => `${p.number} - ${p.name} - ${p.position}`).join('\n');
  el.innerHTML = `
    <div class="row">
      <input type="text" id="tf-${side}-name" value="${escapeHtml(t.name)}" placeholder="Nome completo" />
      <input type="text" id="tf-${side}-short" class="w-80" value="${escapeHtml(t.short_name)}" placeholder="Sigla" maxlength="4" />
    </div>
    <div class="row">
      <label class="muted">Cor:</label>
      <input type="color" id="tf-${side}-color" value="${t.primary_color}" />
      <input type="text" id="tf-${side}-coach" value="${escapeHtml(t.coach || '')}" placeholder="Técnico" />
      <input type="text" id="tf-${side}-form" class="w-80" value="${escapeHtml(t.formation || '4-3-3')}" placeholder="4-3-3" />
    </div>
    <div class="row">
      <input type="number" id="tf-${side}-agg" value="${t.aggregate_score ?? ''}" placeholder="Placar ida (agregado opcional)" />
      <label class="file-btn">
        <i data-lucide="upload"></i>
        <span>Enviar Escudo</span>
        <input type="file" id="tf-${side}-logo-file" accept="image/*" />
      </label>
    </div>
    <label class="muted">Jogadores (1 por linha: <code>Nº - Nome - Posição</code>)</label>
    <textarea id="tf-${side}-players" rows="5">${escapeHtml(playersText)}</textarea>
    <button class="btn btn-accent" onclick="applyTeamForm('${side}')">Aplicar Time ${side === 'home' ? 'Casa' : 'Visitante'}</button>
  `;
  $(`tf-${side}-logo-file`).addEventListener('change', async (ev) => {
    if (!ev.target.files[0]) return;
    const url = await uploadFile(ev.target.files[0]);
    const updated = { ...state[side], logo_url: url };
    await sendAction({ action: 'update_team', team: side, data: updated }, 'Escudo atualizado');
  });
  if (window.lucide) lucide.createIcons({ attrs: { width: 15, height: 15 } });
}

window.applyTeamForm = async (side) => {
  const cur = state[side];
  const lines = $(`tf-${side}-players`).value.split('\n').map((l) => l.trim()).filter(Boolean);
  const players = lines.map((line, i) => {
    const parts = line.split('-').map((x) => x.trim());
    return {
      id: (cur.players[i] && cur.players[i].id) || `p_${side}_${i}`,
      number: parseInt(parts[0], 10) || (i + 1),
      name: parts[1] || parts[0] || `Jogador ${i + 1}`,
      position: parts[2] || 'JOG',
      starter: i < 11,
      yellow_cards: 0,
      red_card: false,
      goals: 0,
    };
  });
  const aggRaw = $(`tf-${side}-agg`).value.trim();
  const data = {
    ...cur,
    name: $(`tf-${side}-name`).value.trim() || cur.name,
    short_name: ($(`tf-${side}-short`).value.trim() || cur.short_name).toUpperCase(),
    primary_color: $(`tf-${side}-color`).value,
    coach: $(`tf-${side}-coach`).value.trim(),
    formation: $(`tf-${side}-form`).value.trim() || '4-3-3',
    aggregate_score: aggRaw === '' ? null : parseInt(aggRaw, 10),
    players,
  };
  await sendAction({ action: 'update_team', team: side, data }, `Time ${side === 'home' ? 'Casa' : 'Visitante'} atualizado`);
};

function renderSponsorsList() {
  const list = state.sponsors.sponsors || [];
  $('sponsors-list').innerHTML = list.map((sp) => {
    const secs = Math.floor((sp.total_display_ms || 0) / 1000);
    const timeStr = `${Math.floor(secs / 60)}m ${String(secs % 60).padStart(2, '0')}s`;
    const isBanner = state.sponsors.active_banner_sponsor_id === sp.id;
    return `
      <div class="list-item">
        <div class="row">
          ${sp.logo_url ? `<img src="${sp.logo_url}" />` : ''}
          <div>
            <strong>${escapeHtml(sp.name)}</strong> <span class="badge">${sp.tier.toUpperCase()}</span>
            <div class="muted">${sp.duration_sec}s • ${sp.impressions} exibições (${timeStr}) ${sp.event_bindings.length ? '• Eventos: ' + sp.event_bindings.join(', ') : ''}</div>
          </div>
        </div>
        <div class="row">
          <button class="btn btn-xs ${isBanner ? 'btn-warn' : 'btn-accent'}" onclick="sendAction({action:'trigger_sponsor_banner',sponsor_id:${isBanner ? 'null' : `'${sp.id}'`}}, '${isBanner ? 'Banner ocultado' : 'Banner no ar!'}')">${isBanner ? 'Ocultar Banner' : 'Exibir Banner'}</button>
          <button class="btn btn-xs" onclick="toggleSponsorActive('${sp.id}')">${sp.active ? 'Ativo' : 'Pausado'}</button>
          <button class="btn btn-xs btn-danger" onclick="sendAction({action:'delete_sponsor',id:'${sp.id}'}, 'Patrocinador removido')">×</button>
        </div>
      </div>
    `;
  }).join('') || '<div class="muted">Nenhum patrocinador cadastrado. Adicione uma logo acima!</div>';
}

window.toggleSponsorActive = (id) => {
  const sp = (state.sponsors.sponsors || []).find((x) => x.id === id);
  if (!sp) return;
  sendAction({ action: 'upsert_sponsor', sponsor: { ...sp, active: !sp.active } });
};

// Saved teams DB
async function loadSavedTeams() {
  const res = await fetch('/api/teams');
  if (res.ok) {
    savedTeams = await res.json();
    $('saved-teams-list').innerHTML = savedTeams.map((t) => `
      <div class="list-item">
        <div class="row">
          ${t.logo_url ? `<img src="${t.logo_url}" />` : ''}
          <strong>${escapeHtml(t.name)} (${escapeHtml(t.short_name)})</strong>
        </div>
        <div class="row">
          <button class="btn btn-xs btn-accent" onclick="loadTeamToSide('${t.id}','home')">→ Casa</button>
          <button class="btn btn-xs btn-accent" onclick="loadTeamToSide('${t.id}','away')">→ Visitante</button>
          <button class="btn btn-xs btn-danger" onclick="deleteSavedTeam('${t.id}')">×</button>
        </div>
      </div>
    `).join('') || '<div class="muted">Nenhum time salvo ainda.</div>';
  }
}

window.saveCurrentTeamToDb = async (side) => {
  const t = state[side];
  const res = await fetch('/api/teams', {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      id: t.team_id || '',
      name: t.name,
      short_name: t.short_name,
      primary_color: t.primary_color,
      secondary_color: t.secondary_color,
      logo_url: t.logo_url,
      coach: t.coach,
      formation: t.formation,
      players: t.players,
    }),
  });
  if (res.ok) {
    showToast(`Time "${t.name}" salvo na biblioteca`);
    loadSavedTeams();
  }
};

window.loadTeamToSide = async (id, side) => {
  const t = savedTeams.find((x) => x.id === id);
  if (!t) return;
  const cur = state[side];
  await sendAction({
    action: 'update_team',
    team: side,
    data: {
      ...cur,
      team_id: t.id,
      name: t.name,
      short_name: t.short_name,
      primary_color: t.primary_color,
      secondary_color: t.secondary_color,
      logo_url: t.logo_url,
      coach: t.coach,
      formation: t.formation,
      players: t.players,
    },
  }, `${t.name} carregado em ${side === 'home' ? 'Casa' : 'Visitante'}`);
};

window.deleteSavedTeam = async (id) => {
  await fetch(`/api/teams/${id}`, { method: 'DELETE', headers: authHeaders() });
  showToast('Time removido da biblioteca');
  loadSavedTeams();
};

// Event bindings
$('btn-undo').onclick = () => sendAction({ action: 'undo' }, 'Ação desfeita');
$('btn-redo').onclick = () => sendAction({ action: 'redo' }, 'Ação refeita');
$('btn-swap').onclick = () => sendAction({ action: 'swap_teams' }, 'Lados invertidos');
$('preset-select').onchange = (e) => sendAction({ action: 'set_preset', preset: e.target.value }, `Modalidade: ${e.target.value.toUpperCase()}`);
$('btn-clock-toggle').onclick = () => sendAction({ action: 'clock_toggle' });
$('dock-clock-toggle').onclick = () => sendAction({ action: 'clock_toggle' });
$('dock-scorebug-toggle').onclick = () => {
  if (!state) return;
  const next = !state.overlay.scorebug_visible;
  sendAction({ action: 'update_overlay', overlay: { ...state.overlay, scorebug_visible: next } }, next ? 'Placar exibido no OBS' : 'Placar ocultado no OBS');
};
$('btn-clock-reset').onclick = () => { if (confirm('Zerar o cronômetro?')) sendAction({ action: 'clock_reset' }, 'Cronômetro zerado'); };
$('btn-clock-set').onclick = () => {
  const [m, s] = ($('clock-set-input').value || '0:0').split(':').map((n) => parseInt(n, 10) || 0);
  sendAction({ action: 'clock_set', ms: (m * 60 + s) * 1000 }, 'Tempo atualizado');
};
$('btn-added-show').onclick = () => sendAction({ action: 'set_added_time', minutes: parseInt($('added-min').value, 10) || 0, show: true }, 'Acréscimos no ar');
$('btn-added-hide').onclick = () => sendAction({ action: 'set_added_time', minutes: parseInt($('added-min').value, 10) || 0, show: false }, 'Acréscimos ocultados');

document.querySelectorAll('#periods-grid button').forEach((b) => {
  b.onclick = () => sendAction({ action: 'set_period', period: b.dataset.period }, `Período: ${b.textContent}`);
});

$('btn-record-goal').onclick = () => {
  const player = $('ev-goal-player').value.trim();
  sendAction({
    action: 'goal',
    team: $('ev-goal-team').value,
    delta: 1,
    kind: $('ev-goal-kind').value,
    player_name: player || null,
    player_number: parseInt($('ev-goal-num').value, 10) || null,
    assist_name: $('ev-goal-assist').value.trim() || null,
    animate: true,
  }, `Animação de GOL enviada${player ? ': ' + player : ''}`);
  $('ev-goal-player').value = '';
  $('ev-goal-num').value = '';
  $('ev-goal-assist').value = '';
};

$('btn-record-card').onclick = () => {
  const name = $('ev-card-player').value.trim() || 'Jogador';
  sendAction({
    action: 'record_card',
    team: $('ev-card-team').value,
    kind: $('ev-card-kind').value,
    player_name: name,
    player_number: parseInt($('ev-card-num').value, 10) || null,
  }, `Cartão registrado: ${name}`);
  $('ev-card-player').value = '';
  $('ev-card-num').value = '';
};

$('btn-record-sub').onclick = () => {
  const pIn = $('ev-sub-in').value.trim() || 'Reserva';
  const pOut = $('ev-sub-out').value.trim() || 'Titular';
  sendAction({
    action: 'record_substitution',
    team: $('ev-sub-team').value,
    player_in_name: pIn,
    player_in_number: parseInt($('ev-sub-in-num').value, 10) || null,
    player_out_name: pOut,
    player_out_number: parseInt($('ev-sub-out-num').value, 10) || null,
  }, `Substituição enviada: ${pIn} / ${pOut}`);
  $('ev-sub-in').value = '';
  $('ev-sub-in-num').value = '';
  $('ev-sub-out').value = '';
  $('ev-sub-out-num').value = '';
};

$('btn-new-match').onclick = () => {
  if (confirm('Iniciar uma nova partida? O placar, cronômetro e eventos atuais serão zerados.')) {
    sendAction({ action: 'new_match', preset: state.preset }, 'Nova partida iniciada');
  }
};

// Overlay toggles
function pushOverlayUpdate(toast = null) {
  if (!state) return;
  sendAction({
    action: 'update_overlay',
    overlay: {
      ...state.overlay,
      scorebug_visible: $('ov-scorebug').checked,
      show_fouls: $('ov-fouls').checked,
      penalties_visible: $('ov-penalties').checked,
      matchup_visible: $('ov-matchup').checked,
      lineups_visible: $('ov-lineups').checked,
      stats_visible: $('ov-stats').checked,
      halftime_visible: $('ov-halftime').checked,
      ticker_visible: $('ov-ticker').checked,
      ticker_text: $('ov-ticker-text').value,
    },
  }, toast);
}

['ov-scorebug', 'ov-fouls', 'ov-penalties', 'ov-matchup', 'ov-lineups', 'ov-stats', 'ov-halftime', 'ov-ticker'].forEach((id) => {
  $(id).onchange = () => pushOverlayUpdate();
});
$('btn-save-overlay').onclick = () => pushOverlayUpdate('Overlay atualizado');

// Lower third preview -> On-Air
function updateLtPreview() {
  $('ltp-badge').textContent = $('lt-badge').value || 'AO VIVO';
  $('ltp-title').textContent = $('lt-title').value || 'Pré-visualização';
  $('ltp-sub').textContent = $('lt-subtitle').value || '';
}
['lt-badge', 'lt-title', 'lt-subtitle'].forEach((id) => $(id).addEventListener('input', updateLtPreview));

$('btn-lt-on').onclick = () => {
  sendAction({
    action: 'update_overlay',
    overlay: {
      ...state.overlay,
      lower_third: {
        badge: $('lt-badge').value || 'AO VIVO',
        title: $('lt-title').value,
        subtitle: $('lt-subtitle').value,
        visible: true,
        preview: false,
      },
    },
  }, 'Tarja colocada no ar');
};
$('btn-lt-off').onclick = () => {
  sendAction({
    action: 'update_overlay',
    overlay: { ...state.overlay, lower_third: { ...state.overlay.lower_third, visible: false } },
  }, 'Tarja ocultada');
};

// Meta
$('btn-save-meta').onclick = () => {
  sendAction({
    action: 'update_meta',
    meta: {
      ...state.meta,
      competition: $('meta-comp').value,
      round: $('meta-round').value,
      stadium: $('meta-stadium').value,
      date_label: $('meta-date').value,
      referee: $('meta-referee').value,
    },
  }, 'Metadados salvos');
};

// Sponsors (auto-save toggles)
function pushSponsorsConfig() {
  if (!state) return;
  sendAction({
    action: 'update_sponsors_config',
    config: {
      ...state.sponsors,
      enabled: $('sp-enabled').checked,
      show_in_scorebug: $('sp-in-scorebug').checked,
      show_corner_bug: $('sp-corner-bug').checked,
    },
  }, 'Exibição de patrocinadores atualizada');
}
['sp-enabled', 'sp-in-scorebug', 'sp-corner-bug'].forEach((id) => {
  $(id).onchange = pushSponsorsConfig;
});

$('sp-logo-file').onchange = async (e) => {
  if (!e.target.files[0]) return;
  const file = e.target.files[0];
  const url = await uploadFile(file);
  $('sp-logo-url').value = url;
  $('sp-logo-label').textContent = file.name.length > 16 ? file.name.slice(0, 14) + '…' : file.name;
  $('sp-logo-preview').src = url;
  $('sp-logo-preview').classList.remove('hidden');
};

$('btn-sp-save').onclick = () => {
  const bindings = [...document.querySelectorAll('.sp-bind:checked')].map((c) => c.value);
  const name = $('sp-name').value.trim() || 'Patrocinador';
  sendAction({
    action: 'upsert_sponsor',
    sponsor: {
      id: $('sp-edit-id').value || '',
      name,
      logo_url: $('sp-logo-url').value.trim(),
      tagline: $('sp-tagline').value.trim() || null,
      qr_url: $('sp-qr').value.trim() || null,
      tier: $('sp-tier').value,
      bg_mode: $('sp-bg').value,
      duration_sec: parseInt($('sp-duration').value, 10) || 10,
      active: true,
      order: (state.sponsors.sponsors || []).length,
      event_bindings: bindings,
      impressions: 0,
      total_display_ms: 0,
    },
  }, `Patrocinador "${name}" salvo`);
  $('sp-name').value = '';
  $('sp-tagline').value = '';
  $('sp-qr').value = '';
  $('sp-logo-url').value = '';
  $('sp-logo-file').value = '';
  $('sp-logo-label').textContent = 'Enviar Logo';
  $('sp-logo-preview').classList.add('hidden');
  document.querySelectorAll('.sp-bind').forEach((c) => { c.checked = false; });
};

// Theme & Channel Logo
$('cfg-scale').oninput = () => { $('cfg-scale-val').textContent = Number($('cfg-scale').value).toFixed(2); };
$('channel-logo-file').onchange = async (e) => {
  if (!e.target.files[0]) return;
  const url = await uploadFile(e.target.files[0]);
  sendAction({ action: 'update_overlay', overlay: { ...state.overlay, channel_logo_url: url } }, 'Logo do canal atualizada');
};
$('btn-save-theme').onclick = () => {
  sendAction({
    action: 'update_theme',
    theme: {
      theme: $('cfg-theme').value,
      position: $('cfg-pos').value,
      scale: parseFloat($('cfg-scale').value) || 1.0,
      safe_margin_px: parseInt($('cfg-margin').value, 10) || 36,
      custom_css: $('cfg-css').value,
      sound_enabled: $('cfg-sound').checked,
    },
  }, 'Tema aplicado ao overlay');
};

// PIN
$('btn-set-pin').onclick = () => {
  const p = $('cfg-pin').value.trim();
  sendAction({ action: 'set_pin', pin: p || null }, p ? 'PIN ativado' : 'PIN removido');
  if (p) {
    pinCode = p;
    localStorage.setItem('futplacar_pin', p);
  } else {
    pinCode = '';
    localStorage.removeItem('futplacar_pin');
  }
};
$('btn-pin-save').onclick = () => {
  pinCode = $('pin-input').value.trim();
  localStorage.setItem('futplacar_pin', pinCode);
  $('pin-bar').classList.add('hidden');
  showToast('PIN salvo');
};

// OBS
$('btn-obs-save').onclick = () => {
  sendAction({
    action: 'update_obs',
    obs: {
      enabled: $('obs-enabled').checked,
      auto_switch_scenes: $('obs-auto').checked,
      host: $('obs-host').value.trim() || '127.0.0.1',
      port: parseInt($('obs-port').value, 10) || 4455,
      password: $('obs-pass').value,
      scene_prematch: $('obs-sc-pre').value.trim(),
      scene_live: $('obs-sc-live').value.trim(),
      scene_halftime: $('obs-sc-half').value.trim(),
      scene_fulltime: $('obs-sc-full').value.trim(),
    },
  }, 'Configuração do OBS salva');
};
$('btn-obs-test').onclick = async () => {
  $('obs-status').textContent = 'Testando conexão com OBS...';
  const res = await fetch('/api/obs/test', { method: 'POST', headers: authHeaders() });
  const data = await res.json();
  $('obs-status').textContent = data.ok ? 'Conectado ao OBS WebSocket!' : `Erro: ${data.error}`;
  showToast(data.ok ? 'OBS conectado!' : data.error, !data.ok);
};
$('btn-obs-replay').onclick = async () => {
  const res = await fetch('/api/obs/replay', { method: 'POST', headers: authHeaders() });
  const data = await res.json();
  $('obs-status').textContent = data.ok ? 'Replay salvo no OBS!' : `Erro: ${data.error}`;
  showToast(data.ok ? 'Replay salvo no OBS!' : data.error, !data.ok);
};

// Keyboard shortcuts (capture phase on window so focused buttons/switches never block or double-fire)
function isTypingElement(el) {
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const t = (el.type || 'text').toLowerCase();
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'color', 'range'].includes(t);
  }
  return false;
}

window.addEventListener('keydown', (e) => {
  if (e.repeat || !state) return;
  if (isTypingElement(document.activeElement)) return;

  const key = (e.key || '').toLowerCase();
  const hasMod = e.ctrlKey || e.metaKey || e.altKey;

  if (e.code === 'Space' && !hasMod) {
    e.preventDefault();
    e.stopPropagation();
    if (document.activeElement && document.activeElement.tagName === 'BUTTON') {
      document.activeElement.blur();
    }
    sendAction({ action: 'clock_toggle' });
  } else if ((e.ctrlKey || e.metaKey) && !e.altKey && key === 'z') {
    e.preventDefault();
    sendAction({ action: 'undo' }, 'Desfeito');
  } else if ((e.ctrlKey || e.metaKey) && !e.altKey && key === 'y') {
    e.preventDefault();
    sendAction({ action: 'redo' }, 'Refeito');
  } else if (!hasMod && key === 'q') {
    e.preventDefault();
    quickGoal('home', 1);
  } else if (!hasMod && key === 'a') {
    e.preventDefault();
    quickGoal('home', -1);
  } else if (!hasMod && key === 'w') {
    e.preventDefault();
    quickGoal('away', 1);
  } else if (!hasMod && key === 's') {
    e.preventDefault();
    quickGoal('away', -1);
  }
}, true);

async function loadServerInfo() {
  const res = await fetch('/api/info');
  if (!res.ok) return;
  serverInfo = await res.json();
  const qrUrl = `/api/qr?text=${encodeURIComponent(serverInfo.control_ip_url)}`;
  $('network-info').innerHTML = `
    <img src="${qrUrl}" alt="QR Controle Mobile" />
    <div style="flex:1;line-height:1.7;font-size:13px">
      <div><strong>OBS Overlay (mDNS):</strong> <code>${serverInfo.overlay_url}</code></div>
      <div><strong>OBS Overlay (IP):</strong> <code>${serverInfo.overlay_ip_url}</code></div>
      <div><strong>Celular/Tablet (mDNS):</strong> <code>${serverInfo.control_url}</code></div>
      <div><strong>Celular/Tablet (IP):</strong> <code>${serverInfo.control_ip_url}</code></div>
      <div class="muted">mDNS (${serverInfo.mdns_host}): ${serverInfo.mdns_active ? 'Ativo' : 'Fallback IP'} • Porta ${serverInfo.port}</div>
    </div>
  `;
}

function eventLabel(kind) {
  return {
    goal: 'Gol',
    own_goal: 'Gol Contra',
    penalty_goal: 'Gol (Pênalti)',
    yellow_card: 'Cartão Amarelo',
    second_yellow: '2º Amarelo / Vermelho',
    red_card: 'Cartão Vermelho',
  }[kind] || 'Evento';
}

function escapeHtml(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function connectWs() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws`);
  ws.onopen = () => $('ws-dot').classList.add('ok');
  ws.onclose = () => {
    $('ws-dot').classList.remove('ok');
    setTimeout(connectWs, 1200);
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'full_state') {
      state = msg.state;
      serverOffsetMs = msg.server_time_ms - Date.now();
      lastClockTxt = '';
      updateClockDisplay();
      renderAll(msg.can_undo, msg.can_redo);
    }
  };
}

if (window.lucide) lucide.createIcons();
loadServerInfo();
loadSavedTeams();
connectWs();
