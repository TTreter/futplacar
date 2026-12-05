(() => {
  const path = window.location.pathname.replace(/\/+$/, '');
  const layerMode =
    path.endsWith('/scorebug') ? 'scorebug' :
    path.endsWith('/lower-third') ? 'lower-third' :
    path.endsWith('/stats') ? 'stats' :
    path.endsWith('/sponsors') ? 'sponsors' : 'all';

  let state = null;
  let serverOffsetMs = 0;
  let popupTimer = null;
  let popupExitTimer = null;
  let prevHomeScore = null;
  let prevAwayScore = null;
  let sponsorIndex = 0;
  let sponsorRotTimer = null;

  const $ = (id) => document.getElementById(id);

  function applyLayerVisibility() {
    const show = (id, allowed) => {
      const el = $(id);
      if (el) el.classList.toggle('hidden', !allowed);
    };
    show('layer-scorebug', layerMode === 'all' || layerMode === 'scorebug');
    show('layer-events', layerMode === 'all' || layerMode === 'scorebug');
    show('layer-lower-third', layerMode === 'all' || layerMode === 'lower-third');
    show('layer-stats', layerMode === 'all' || layerMode === 'stats');
    show('layer-sponsors', layerMode === 'all' || layerMode === 'sponsors');
    show('channel-bug', layerMode === 'all');
  }

  function playBeep(type) {
    if (!state || !state.theme || !state.theme.sound_enabled) return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      if (type === 'goal') {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(523.25, ctx.currentTime);
        osc.frequency.setValueAtTime(659.25, ctx.currentTime + 0.14);
        osc.frequency.setValueAtTime(783.99, ctx.currentTime + 0.28);
        gain.gain.setValueAtTime(0.18, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.8);
        osc.start();
        osc.stop(ctx.currentTime + 0.8);
      } else {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(880, ctx.currentTime);
        gain.gain.setValueAtTime(0.08, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.2);
        osc.start();
        osc.stop(ctx.currentTime + 0.2);
      }
    } catch (_) {}
  }

  function formatClock(clock) {
    const now = Date.now() + serverOffsetMs;
    const live = clock.running && clock.started_at_epoch_ms
      ? Math.max(0, now - clock.started_at_epoch_ms)
      : 0;
    const elapsed = Math.max(0, (clock.accumulated_ms || 0) + live);
    let displayMs = elapsed;
    if (clock.direction === 'down') {
      displayMs = Math.max(0, (clock.period_duration_ms || 0) - elapsed);
    }
    const totalSec = Math.floor(displayMs / 1000);
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }

  function periodLabel(p) {
    const map = {
      pre_match: 'PRÉ',
      first_half: '1º T',
      half_time: 'INT',
      second_half: '2º T',
      extra_first: 'PRO 1',
      extra_second: 'PRO 2',
      penalties: 'PÊN',
      full_time: 'FIM',
    };
    return map[p] || '1º T';
  }

  let lastOverlayClock = '';
  function updateOverlayClock() {
    if (!state || !state.clock) return;
    const txt = formatClock(state.clock);
    if (txt !== lastOverlayClock) {
      lastOverlayClock = txt;
      $('sb-clock').textContent = txt;
    }
  }

  function bgClass(mode) {
    if (mode === 'light') return 'bg-light';
    if (mode === 'dark') return 'bg-dark';
    return '';
  }

  function reportImpression(sponsorId, displayMs) {
    fetch('/api/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'record_sponsor_impression',
        sponsor_id: sponsorId,
        display_ms: displayMs,
      }),
    }).catch(() => {});
  }

  function setupSponsorRotation() {
    if (sponsorRotTimer) clearTimeout(sponsorRotTimer);
    if (!state || !state.sponsors || !state.sponsors.enabled) {
      $('sb-sponsor').classList.add('hidden');
      $('corner-sponsor').classList.add('hidden');
      return;
    }

    const activeList = (state.sponsors.sponsors || []).filter((s) => s.active && s.logo_url);
    if (activeList.length === 0) {
      $('sb-sponsor').classList.add('hidden');
      $('corner-sponsor').classList.add('hidden');
      return;
    }

    const sp = activeList[sponsorIndex % activeList.length];
    const durSec = Math.max(3, sp.duration_sec || 10);

    // Scorebug sponsor
    if (state.sponsors.show_in_scorebug && state.overlay.scorebug_visible) {
      $('sb-sponsor').classList.remove('hidden');
      $('sb-sponsor-label').textContent = sp.tagline || 'OFERECIMENTO';
      $('sb-sponsor-img').src = sp.logo_url;
      $('sb-sponsor-logo-wrap').className = `sb-sponsor-logo-wrap ${bgClass(sp.bg_mode)}`;
    } else {
      $('sb-sponsor').classList.add('hidden');
    }

    // Corner sponsor bug
    if (state.sponsors.show_corner_bug) {
      $('corner-sponsor').classList.remove('hidden');
      $('cs-label').textContent = sp.tagline || 'APOIO';
      $('cs-img').src = sp.logo_url;
      $('cs-box').className = `cs-box ${bgClass(sp.bg_mode)}`;
    } else {
      $('corner-sponsor').classList.add('hidden');
    }

    if (state.sponsors.show_in_scorebug || state.sponsors.show_corner_bug) {
      reportImpression(sp.id, durSec * 1000);
    }

    sponsorRotTimer = setTimeout(() => {
      sponsorIndex = (sponsorIndex + 1) % activeList.length;
      setupSponsorRotation();
    }, durSec * 1000);
  }

  function renderSponsorBanner() {
    const el = $('sponsor-banner');
    if (!state || !state.sponsors || !state.sponsors.enabled || !state.sponsors.active_banner_sponsor_id) {
      el.classList.add('hidden');
      return;
    }
    const sp = (state.sponsors.sponsors || []).find((x) => x.id === state.sponsors.active_banner_sponsor_id);
    if (!sp) {
      el.classList.add('hidden');
      return;
    }
    $('spb-img').src = sp.logo_url;
    $('spb-logo-box').className = `spb-logo-box ${bgClass(sp.bg_mode)}`;
    $('spb-tag').textContent = sp.tagline || 'OFERECIMENTO';
    $('spb-name').textContent = sp.name;
    if (sp.qr_url && sp.qr_url.trim()) {
      $('spb-qr-wrap').classList.remove('hidden');
      $('spb-qr-img').src = `/api/qr?text=${encodeURIComponent(sp.qr_url.trim())}`;
    } else {
      $('spb-qr-wrap').classList.add('hidden');
    }
    el.classList.remove('hidden');
  }

  function renderCenterCard() {
    const card = $('center-card');
    const ov = state.overlay;
    if (!ov.matchup_visible && !ov.stats_visible && !ov.lineups_visible && !ov.halftime_visible) {
      card.classList.add('hidden');
      return;
    }

    const activeSponsors = (state.sponsors.sponsors || []).filter((s) => s.active && s.logo_url);
    const sponsorGridHtml = state.sponsors.enabled && activeSponsors.length > 0
      ? `<div class="cc-sponsors-grid">${activeSponsors.map((s) => `<img src="${s.logo_url}" alt="${escapeHtml(s.name)}" />`).join('')}</div>`
      : '';

    if (ov.matchup_visible) {
      card.innerHTML = `
        <div class="cc-header">
          <div class="cc-comp">${escapeHtml(state.meta.competition)} • ${escapeHtml(state.meta.round)}</div>
          <div class="cc-title">PRÉ-JOGO</div>
        </div>
        <div class="cc-matchup">
          <div class="cc-team">
            ${state.home.logo_url ? `<img src="${state.home.logo_url}" />` : ''}
            <div class="cc-team-name" style="color:${state.home.primary_color}">${escapeHtml(state.home.name)}</div>
          </div>
          <div class="cc-vs">VS</div>
          <div class="cc-team">
            ${state.away.logo_url ? `<img src="${state.away.logo_url}" />` : ''}
            <div class="cc-team-name" style="color:${state.away.primary_color}">${escapeHtml(state.away.name)}</div>
          </div>
        </div>
        <div class="cc-meta">${escapeHtml(state.meta.stadium)} • ${escapeHtml(state.meta.date_label)}</div>
        ${sponsorGridHtml}
      `;
      card.classList.remove('hidden');
      return;
    }

    if (ov.halftime_visible) {
      const goals = (state.events || []).filter((e) => ['goal', 'own_goal', 'penalty_goal'].includes(e.kind));
      const homeGoals = goals.filter((e) => e.team === 'home').map((e) => `${escapeHtml(e.player_name)} ${e.minute}'`).join('<br/>') || '—';
      const awayGoals = goals.filter((e) => e.team === 'away').map((e) => `${escapeHtml(e.player_name)} ${e.minute}'`).join('<br/>') || '—';
      const title = state.period === 'full_time' ? 'FIM DE JOGO' : 'INTERVALO';
      card.innerHTML = `
        <div class="cc-header">
          <div class="cc-comp">${escapeHtml(state.meta.competition)}</div>
          <div class="cc-title">${title}</div>
        </div>
        <div class="cc-matchup">
          <div class="cc-team">
            ${state.home.logo_url ? `<img src="${state.home.logo_url}" />` : ''}
            <div class="cc-team-name">${escapeHtml(state.home.name)}</div>
            <div style="font-size:13px;color:#cbd5e1;margin-top:4px">${homeGoals}</div>
          </div>
          <div class="cc-vs">${state.home.score} - ${state.away.score}</div>
          <div class="cc-team">
            ${state.away.logo_url ? `<img src="${state.away.logo_url}" />` : ''}
            <div class="cc-team-name">${escapeHtml(state.away.name)}</div>
            <div style="font-size:13px;color:#cbd5e1;margin-top:4px">${awayGoals}</div>
          </div>
        </div>
        ${sponsorGridHtml}
      `;
      card.classList.remove('hidden');
      return;
    }

    if (ov.stats_visible) {
      const st = state.stats;
      const rows = [
        ['Posse de Bola', `${st.home_possession}%`, `${100 - st.home_possession}%`, st.home_possession, 100 - st.home_possession],
        ['Finalizações', st.home_shots, st.away_shots, st.home_shots, st.away_shots],
        ['No Gol', st.home_shots_on_target, st.away_shots_on_target, st.home_shots_on_target, st.away_shots_on_target],
        ['Escanteios', st.home_corners, st.away_corners, st.home_corners, st.away_corners],
        ['Faltas', st.home_fouls, st.away_fouls, st.home_fouls, st.away_fouls],
        ['Impedimentos', st.home_offsides, st.away_offsides, st.home_offsides, st.away_offsides],
      ];
      const rowsHtml = rows.map(([label, hv, av, hn, an]) => {
        const tot = Math.max(1, Number(hn) + Number(an));
        const hp = Math.round((Number(hn) / tot) * 100);
        return `
          <div class="stat-row">
            <div class="stat-val">${hv}</div>
            <div class="stat-mid">
              <div class="stat-label">${label}</div>
              <div class="stat-bar">
                <div style="width:${hp}%;background:${state.home.primary_color}"></div>
                <div style="width:${100 - hp}%;background:${state.away.primary_color}"></div>
              </div>
            </div>
            <div class="stat-val">${av}</div>
          </div>
        `;
      }).join('');
      card.innerHTML = `
        <div class="cc-header">
          <div class="cc-comp">${escapeHtml(state.home.short_name)} ${state.home.score} - ${state.away.score} ${escapeHtml(state.away.short_name)}</div>
          <div class="cc-title">ESTATÍSTICAS DA PARTIDA</div>
        </div>
        ${rowsHtml}
        ${sponsorGridHtml}
      `;
      card.classList.remove('hidden');
      return;
    }

    if (ov.lineups_visible) {
      const parseFormation = (formStr) => {
        const nums = String(formStr || '4-3-3')
          .split('-')
          .map((n) => parseInt(n.trim(), 10))
          .filter((n) => n > 0 && n <= 6);
        return nums.length ? nums : [4, 3, 3];
      };

      const renderHalfPitchPlayers = (team, isHome) => {
        const starters = (team.players || []).slice(0, 11);
        const lines = parseFormation(team.formation);
        const nodes = [];
        // Goalkeeper
        const gk = starters[0];
        if (gk) {
          const x = isHome ? 46 : 754;
          nodes.push({ p: gk, x, y: 150 });
        }
        // Outfield lines
        let idx = 1;
        const xStart = isHome ? 128 : 672;
        const xEnd = isHome ? 345 : 455;
        lines.forEach((count, li) => {
          const t = lines.length === 1 ? 0.5 : li / (lines.length - 1);
          const x = xStart + (xEnd - xStart) * t;
          for (let j = 0; j < count && idx < starters.length; j++) {
            const y = ((j + 1) / (count + 1)) * 300;
            nodes.push({ p: starters[idx++], x, y });
          }
        });
        return nodes.map(({ p, x, y }) => `
          <g transform="translate(${x.toFixed(1)}, ${y.toFixed(1)})">
            <circle r="15" fill="${team.primary_color}" stroke="#ffffff" stroke-width="2.2" />
            <text y="5" text-anchor="middle" fill="#ffffff" font-family="Barlow Condensed, sans-serif" font-weight="800" font-size="14">${p.number}</text>
            <text y="28" text-anchor="middle" fill="#f8fafc" font-family="Inter, sans-serif" font-weight="700" font-size="10">${escapeHtml(p.name.split(' ')[0])}</text>
          </g>
        `).join('');
      };

      const pitchSvg = `
        <div class="lineup-pitch-wrap">
          <svg viewBox="0 0 800 300" xmlns="http://www.w3.org/2000/svg">
            <rect x="14" y="14" width="772" height="272" fill="none" stroke="rgba(255,255,255,0.45)" stroke-width="2" />
            <line x1="400" y1="14" x2="400" y2="286" stroke="rgba(255,255,255,0.45)" stroke-width="2" />
            <circle cx="400" cy="150" r="46" fill="none" stroke="rgba(255,255,255,0.45)" stroke-width="2" />
            <rect x="14" y="76" width="84" height="148" fill="none" stroke="rgba(255,255,255,0.4)" stroke-width="2" />
            <rect x="702" y="76" width="84" height="148" fill="none" stroke="rgba(255,255,255,0.4)" stroke-width="2" />
            ${renderHalfPitchPlayers(state.home, true)}
            ${renderHalfPitchPlayers(state.away, false)}
          </svg>
        </div>
      `;

      const renderTeamList = (t) => `
        <div class="lineup-col">
          <h3 style="border-color:${t.primary_color}">${escapeHtml(t.name)} <span style="opacity:.65;font-size:13px">(${escapeHtml(t.formation)})</span></h3>
          ${(t.players || []).map((p) => `
            <div class="lineup-player">
              <span class="lp-num">${p.number}</span>
              <span>${escapeHtml(p.name)}</span>
              <span class="lp-pos">${escapeHtml(p.position)}</span>
            </div>
          `).join('')}
          <div style="margin-top:8px;font-size:12px;color:#94a3b8">Técnico: ${escapeHtml(t.coach || '—')}</div>
        </div>
      `;
      card.innerHTML = `
        <div class="cc-header">
          <div class="cc-comp">${escapeHtml(state.meta.competition)}</div>
          <div class="cc-title">ESCALAÇÕES & FORMAÇÃO</div>
        </div>
        ${pitchSvg}
        <div class="lineups-grid">
          ${renderTeamList(state.home)}
          ${renderTeamList(state.away)}
        </div>
      `;
      card.classList.remove('hidden');
    }
  }

  function renderState() {
    if (!state) return;

    // Theme & Position
    document.body.className = `theme-${state.theme.theme || 'broadcast'} pos-${state.theme.position || 'top-left'}`;
    document.documentElement.style.setProperty('--scale', state.theme.scale || 1);
    document.documentElement.style.setProperty('--safe', `${state.theme.safe_margin_px ?? 36}px`);
    $('custom-css-slot').textContent = state.theme.custom_css || '';

    // Channel watermark
    if (state.overlay.channel_logo_url) {
      $('channel-bug-img').src = state.overlay.channel_logo_url;
      $('channel-bug').classList.remove('hidden');
    } else {
      $('channel-bug').classList.add('hidden');
    }

    // Scorebug
    $('scorebug-wrap').classList.toggle('off', !state.overlay.scorebug_visible);
    $('sb-period').textContent = periodLabel(state.period);
    $('sb-added').textContent = `+${state.clock.added_time_min}`;
    $('sb-added').classList.toggle('hidden', !state.clock.show_added_time || state.clock.added_time_min <= 0);

    $('sb-home-code').textContent = state.home.short_name;
    $('sb-away-code').textContent = state.away.short_name;
    if (prevHomeScore !== null && state.home.score !== prevHomeScore) {
      const el = $('sb-home-score');
      el.classList.remove('flash');
      void el.offsetWidth;
      el.classList.add('flash');
    }
    if (prevAwayScore !== null && state.away.score !== prevAwayScore) {
      const el = $('sb-away-score');
      el.classList.remove('flash');
      void el.offsetWidth;
      el.classList.add('flash');
    }
    prevHomeScore = state.home.score;
    prevAwayScore = state.away.score;
    $('sb-home-score').textContent = state.home.score;
    $('sb-away-score').textContent = state.away.score;
    $('sb-home-color').style.background = state.home.primary_color;
    $('sb-away-color').style.background = state.away.primary_color;

    if (state.home.logo_url) {
      $('sb-home-logo').src = state.home.logo_url;
      $('sb-home-logo').classList.remove('hidden');
    } else {
      $('sb-home-logo').classList.add('hidden');
    }

    if (state.away.logo_url) {
      $('sb-away-logo').src = state.away.logo_url;
      $('sb-away-logo').classList.remove('hidden');
    } else {
      $('sb-away-logo').classList.add('hidden');
    }

    $('sb-home-cards').innerHTML = '<span class="sb-red-pip"></span>'.repeat(Math.min(4, state.home.red_cards || 0));
    $('sb-away-cards').innerHTML = '<span class="sb-red-pip"></span>'.repeat(Math.min(4, state.away.red_cards || 0));

    // Sub-bar: aggregate & fouls
    const hasAgg = state.home.aggregate_score != null && state.away.aggregate_score != null;
    const hasFouls = !!state.overlay.show_fouls;
    $('sb-agg').classList.toggle('hidden', !hasAgg);
    if (hasAgg) {
      $('sb-agg').textContent = `AGREGADO ${state.home.aggregate_score + state.home.score} - ${state.away.aggregate_score + state.away.score}`;
    }
    $('sb-fouls').classList.toggle('hidden', !hasFouls);
    if (hasFouls) {
      $('sb-fouls').textContent = `FALTAS ${state.home.short_name} ${state.home.fouls}/${state.home.max_fouls} • ${state.away.short_name} ${state.away.fouls}/${state.away.max_fouls}`;
    }
    $('sb-subbar').classList.toggle('hidden', !hasAgg && !hasFouls);

    // Penalties
    const penBar = $('penalties-bar');
    if (state.overlay.penalties_visible) {
      penBar.classList.remove('hidden');
      $('pen-home-code').textContent = state.home.short_name;
      $('pen-away-code').textContent = state.away.short_name;
      $('pen-home-dots').innerHTML = (state.penalties.home || []).map((k) => `<span class="pen-dot ${k}"></span>`).join('');
      $('pen-away-dots').innerHTML = (state.penalties.away || []).map((k) => `<span class="pen-dot ${k}"></span>`).join('');
      $('pen-home-total').textContent = (state.penalties.home || []).filter((k) => k === 'scored').length;
      $('pen-away-total').textContent = (state.penalties.away || []).filter((k) => k === 'scored').length;
    } else {
      penBar.classList.add('hidden');
    }

    // VAR
    const varEl = $('var-banner');
    if (state.overlay.var_state && state.overlay.var_state.active) {
      varEl.classList.remove('hidden');
      const map = { checking: 'CHECANDO...', confirmed: 'DECISÃO: CONFIRMADO', disallowed: 'DECISÃO: ANULADO' };
      $('var-status').textContent = map[state.overlay.var_state.status] || 'VAR';
      $('var-reason').textContent = state.overlay.var_state.reason || '';
    } else {
      varEl.classList.add('hidden');
    }

    // Lower Third
    const lt = state.overlay.lower_third;
    if (lt && lt.visible && lt.title) {
      $('lt-badge').textContent = lt.badge || 'AO VIVO';
      $('lt-title').textContent = lt.title;
      $('lt-subtitle').textContent = lt.subtitle || '';
      $('lower-third').classList.remove('hidden');
    } else {
      $('lower-third').classList.add('hidden');
    }

    // Ticker
    if (state.overlay.ticker_visible && state.overlay.ticker_text) {
      $('ticker-text').textContent = state.overlay.ticker_text;
      $('ticker').classList.remove('hidden');
    } else {
      $('ticker').classList.add('hidden');
    }

    renderSponsorBanner();
    renderCenterCard();
    setupSponsorRotation();
  }

  function showPopup(html, durationMs = 6500) {
    const el = $('event-popup');
    if (popupTimer) clearTimeout(popupTimer);
    if (popupExitTimer) clearTimeout(popupExitTimer);
    el.classList.remove('exiting');
    el.innerHTML = html;
    el.classList.remove('hidden');
    popupTimer = setTimeout(() => {
      el.classList.add('exiting');
      popupExitTimer = setTimeout(() => {
        el.classList.add('hidden');
        el.classList.remove('exiting');
      }, 340);
    }, durationMs);
  }

  function handleAnimation(kind, payload) {
    const sponsorHtml = payload.sponsor
      ? `<div class="ep-sponsor"><span>${escapeHtml(payload.sponsor.tagline || 'Oferecimento')}</span><img src="${payload.sponsor.logo_url}" /></div>`
      : '';

    if (kind === 'goal') {
      playBeep('goal');
      const ev = payload.event;
      const tag = ev.kind === 'penalty_goal' ? ' • PÊNALTI' : ev.kind === 'own_goal' ? ' • GOL CONTRA' : '';
      const num = ev.player_number ? `#${ev.player_number} ` : '';
      const assist = ev.assist_name ? ` • Assist: ${escapeHtml(ev.assist_name)}` : '';
      showPopup(`
        <div class="ep-goal-head" style="background:${payload.team_color}">GOOOL!</div>
        <div class="ep-body">
          ${payload.team_logo ? `<img class="ep-logo" src="${payload.team_logo}" />` : ''}
          <div class="ep-info">
            <div class="ep-title">${num}${escapeHtml(ev.player_name)}</div>
            <div class="ep-sub">${escapeHtml(payload.team_name)} • ${ev.minute}'${tag}${assist}</div>
          </div>
        </div>
        ${sponsorHtml}
      `, 7500);
    } else if (kind === 'card') {
      playBeep('card');
      const ev = payload.event;
      const isRed = ev.kind === 'red_card' || ev.kind === 'second_yellow';
      const label = ev.kind === 'yellow_card' ? 'CARTÃO AMARELO' : ev.kind === 'second_yellow' ? '2º AMARELO • EXPULSO' : 'CARTÃO VERMELHO';
      showPopup(`
        <div class="ep-body">
          <div class="ep-card-icon ${isRed ? 'ep-card-red' : 'ep-card-yellow'}"></div>
          ${payload.team_logo ? `<img class="ep-logo" src="${payload.team_logo}" />` : ''}
          <div class="ep-info">
            <div class="ep-sub">${label} • ${ev.minute}'</div>
            <div class="ep-title">${ev.player_number ? '#' + ev.player_number + ' ' : ''}${escapeHtml(ev.player_name)}</div>
          </div>
        </div>
      `, 5500);
    } else if (kind === 'substitution') {
      const ev = payload.event;
      showPopup(`
        <div class="ep-body">
          ${payload.team_logo ? `<img class="ep-logo" src="${payload.team_logo}" />` : ''}
          <div class="ep-info">
            <div class="ep-sub">SUBSTITUIÇÃO • ${escapeHtml(payload.team_name)} (${ev.minute}')</div>
            <div class="ep-title" style="color:#4ade80;font-size:21px">▲ ENTRA: ${ev.player_number ? '#' + ev.player_number + ' ' : ''}${escapeHtml(ev.player_name)}</div>
            <div class="ep-title" style="color:#f87171;font-size:19px">▼ SAI: ${ev.player_out_number ? '#' + ev.player_out_number + ' ' : ''}${escapeHtml(ev.player_out_name || '')}</div>
          </div>
        </div>
        ${sponsorHtml}
      `, 6000);
    } else if (kind === 'added_time') {
      showPopup(`
        <div class="ep-body">
          <div class="ep-info" style="text-align:center">
            <div class="ep-sub">TEMPO ADICIONAL</div>
            <div class="ep-title" style="color:#fbbf24">+${payload.minutes} MINUTOS DE ACRÉSCIMO</div>
          </div>
        </div>
        ${sponsorHtml}
      `, 5000);
    }
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function connectWs() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'full_state') {
          state = msg.state;
          serverOffsetMs = msg.server_time_ms - Date.now();
          lastOverlayClock = '';
          updateOverlayClock();
          renderState();
        } else if (msg.type === 'animation') {
          handleAnimation(msg.kind, msg.payload);
        }
      } catch (_) {}
    };
    ws.onclose = () => setTimeout(connectWs, 1200);
  }

  applyLayerVisibility();
  connectWs();
  setInterval(updateOverlayClock, 200);
})();
