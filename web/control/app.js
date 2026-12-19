let state = null;
let serverInfo = null;
let serverOffsetMs = 0;
let savedTeams = [];
let pinCode = localStorage.getItem('futplacar_pin') || '';
let hasRevealedLive = false;
let draggingPossession = false;

const searchFilters = {
  events: '',
  teams: '',
  sponsors: '',
};

const PRESET_LABELS = {
  campo: "Campo (2x45')",
  society: "Society (2x25')",
  futsal: "Futsal (2x20' ↓)",
  custom: 'Custom',
};

const $ = (id) => document.getElementById(id);

/* =========================================================
   Tauri v2 Desktop Window Controls (Minimize + Close ONLY)
   ========================================================= */
function initTauriWindow() {
  const tauriWin = window.__TAURI__?.window?.getCurrentWindow?.();
  if (!tauriWin) return;

  document.body.classList.add('is-tauri');

  const btnMin = $('btn-win-min');
  const btnClose = $('btn-win-close');
  if (btnMin) btnMin.addEventListener('click', () => tauriWin.minimize().catch(() => {}));
  if (btnClose) btnClose.addEventListener('click', () => tauriWin.close().catch(() => {}));

  // Fallback drag handler for any non-interactive area inside [data-tauri-drag-region]
  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (!e.target.closest('[data-tauri-drag-region]')) return;
    if (e.target.closest('button, a, input, select, textarea, label, .origin-menu, .air-pill, .search-expand, .window-controls')) {
      return;
    }
    tauriWin.startDragging().catch(() => {});
  });
}

/* =========================================================
   Toast & Networking Helpers
   ========================================================= */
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
  if (!state) return;
  const label = delta > 0
    ? `Gol registrado (${team === 'home' ? state.home.short_name : state.away.short_name})`
    : 'Placar ajustado';
  sendAction({ action: 'goal', team, delta, animate: delta > 0 }, label);
};

window.triggerVar = (active, status) => {
  sendAction(
    { action: 'trigger_var', active, status, reason: $('var-reason').value || 'Revisão' },
    active ? `VAR: ${status}` : 'VAR ocultado'
  );
};

// XHR upload so #6 Button-to-Progress receives live percentage
function uploadFile(file, onProgress = null) {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.append('file', file);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload');
    const headers = authHeaders();
    Object.entries(headers).forEach(([k, v]) => xhr.setRequestHeader(k, v));

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && onProgress) {
        onProgress(Math.min(0.95, ev.loaded / ev.total));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const data = JSON.parse(xhr.responseText);
          if (onProgress) onProgress(1);
          showToast('Imagem enviada com sucesso');
          resolve(data.url);
        } catch (err) {
          showToast('Falha no upload da imagem', true);
          reject(err);
        }
      } else {
        showToast('Falha no upload da imagem', true);
        reject(new Error('Falha no upload'));
      }
    };
    xhr.onerror = () => {
      showToast('Falha no upload da imagem', true);
      reject(new Error('Falha de rede no upload'));
    };
    xhr.send(fd);
  });
}

/* =========================================================
   #1 Toggle Squash
   ========================================================= */
function initToggleSquash() {
  document.addEventListener('change', (e) => {
    const input = e.target;
    if (!input.matches('.toggle input[type="checkbox"]')) return;
    input.classList.remove('squash-on', 'squash-off');
    void input.offsetWidth;
    input.classList.add(input.checked ? 'squash-on' : 'squash-off');
    clearTimeout(input._squashTimer);
    input._squashTimer = setTimeout(() => {
      input.classList.remove('squash-on', 'squash-off');
    }, 340);
  });
}

/* =========================================================
   #2 Hold to Confirm (RAF fill & smooth drain-back)
   ========================================================= */
function setupHoldInteraction(getTarget, onConfirm) {
  let activeEl = null;
  let rafId = null;
  let startTime = 0;
  let startProgress = 0;
  let currentProgress = 0;
  let durationMs = 800;
  let mode = 'idle'; // 'hold' | 'drain'

  const setProgress = (el, p) => {
    currentProgress = Math.max(0, Math.min(1, p));
    el.style.setProperty('--hold-p', currentProgress.toFixed(4));
  };

  const stopRaf = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const stepHold = (now) => {
    if (!activeEl || mode !== 'hold') return;
    const elapsed = now - startTime;
    const p = startProgress + elapsed / durationMs;
    setProgress(activeEl, p);
    if (p >= 1) {
      const doneEl = activeEl;
      stopRaf();
      mode = 'idle';
      doneEl.classList.remove('is-holding');
      doneEl.classList.add('is-confirmed');
      setTimeout(() => doneEl.classList.remove('is-confirmed'), 340);
      setTimeout(() => {
        if (mode === 'idle' || activeEl !== doneEl) {
          doneEl.style.setProperty('--hold-p', '0');
        }
      }, 220);
      activeEl = null;
      onConfirm(doneEl);
      return;
    }
    rafId = requestAnimationFrame(stepHold);
  };

  const stepDrain = (now) => {
    if (!activeEl || mode !== 'drain') return;
    const drainDuration = Math.max(180, durationMs * 0.42);
    const elapsed = now - startTime;
    const p = startProgress - elapsed / drainDuration;
    if (p <= 0) {
      setProgress(activeEl, 0);
      stopRaf();
      mode = 'idle';
      activeEl = null;
      return;
    }
    setProgress(activeEl, p);
    rafId = requestAnimationFrame(stepDrain);
  };

  const startHold = (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const el = getTarget(e.target);
    if (!el || el.disabled) return;
    stopRaf();
    if (activeEl && activeEl !== el) {
      activeEl.classList.remove('is-holding');
      activeEl.style.setProperty('--hold-p', '0');
    }
    activeEl = el;
    durationMs = parseInt(el.dataset.holdMs || '800', 10);
    const existing = parseFloat(getComputedStyle(el).getPropertyValue('--hold-p')) || 0;
    startProgress = existing > 0.95 ? 0 : existing;
    startTime = performance.now();
    mode = 'hold';
    el.classList.add('is-holding');
    try { el.setPointerCapture(e.pointerId); } catch (_) {}
    rafId = requestAnimationFrame(stepHold);
  };

  const cancelHold = () => {
    if (!activeEl || mode !== 'hold') return;
    stopRaf();
    activeEl.classList.remove('is-holding');
    startProgress = currentProgress;
    startTime = performance.now();
    mode = 'drain';
    rafId = requestAnimationFrame(stepDrain);
  };

  document.addEventListener('pointerdown', startHold);
  document.addEventListener('pointerup', cancelHold);
  document.addEventListener('pointercancel', cancelHold);
  window.addEventListener('blur', cancelHold);
}

function initHoldToConfirm() {
  setupHoldInteraction(
    (target) => target.closest('.btn-hold'),
    (el) => {
      if (el.id === 'btn-new-match') {
        if (state) sendAction({ action: 'new_match', preset: state.preset }, 'Nova partida iniciada');
        return;
      }
      if (el.id === 'btn-clock-reset') {
        sendAction({ action: 'clock_reset' }, 'Cronômetro zerado');
        return;
      }
      if (el.id === 'btn-penalty-reset') {
        sendAction({ action: 'penalty_reset' }, 'Pênaltis resetados');
        return;
      }
      const action = el.dataset.holdAction;
      const id = el.dataset.holdId;
      if (action === 'delete_event' && id) {
        sendAction({ action: 'delete_event', event_id: id }, 'Evento removido');
      } else if (action === 'delete_team' && id) {
        deleteSavedTeam(id);
      } else if (action === 'delete_sponsor' && id) {
        sendAction({ action: 'delete_sponsor', id }, 'Patrocinador removido');
      }
    }
  );
}

/* =========================================================
   #3 Magnetic Buttons
   ========================================================= */
function initMagneticButtons() {
  const canHover = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!canHover || reduced) return;

  document.querySelectorAll('.magnetic').forEach((btn) => {
    btn.addEventListener('pointermove', (e) => {
      if (btn.disabled) return;
      const r = btn.getBoundingClientRect();
      const nx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2);
      const ny = (e.clientY - (r.top + r.height / 2)) / (r.height / 2);
      const bx = Math.max(-1, Math.min(1, nx)) * 4;
      const by = Math.max(-1, Math.min(1, ny)) * 4;
      btn.classList.add('is-magnetized');
      btn.style.setProperty('--mag-x', `${bx.toFixed(2)}px`);
      btn.style.setProperty('--mag-y', `${by.toFixed(2)}px`);
      btn.style.setProperty('--mag-lx', `${(bx * 1.45).toFixed(2)}px`);
      btn.style.setProperty('--mag-ly', `${(by * 1.45).toFixed(2)}px`);
    });
    btn.addEventListener('pointerleave', () => {
      btn.classList.remove('is-magnetized');
      btn.style.setProperty('--mag-x', '0px');
      btn.style.setProperty('--mag-y', '0px');
      btn.style.setProperty('--mag-lx', '0px');
      btn.style.setProperty('--mag-ly', '0px');
    });
  });
}

/* =========================================================
   #4 Tab Pill Glide (leading edge shoots ahead, trailing catches up)
   ========================================================= */
function createTabGlide(trackId, pillId, itemSelector) {
  const track = $(trackId);
  const pill = $(pillId);
  if (!track || !pill) return () => {};
  let prevLeft = null;

  const move = (instant = false) => {
    const active = track.querySelector(`${itemSelector}.active`);
    if (!active) return;
    const newLeft = active.offsetLeft;
    const newRight = track.clientWidth - (active.offsetLeft + active.offsetWidth);

    if (instant || prevLeft === null) {
      pill.classList.remove('glide-left', 'glide-right');
      pill.style.left = `${newLeft}px`;
      pill.style.right = `${newRight}px`;
      prevLeft = newLeft;
      return;
    }

    const dirClass = newLeft >= prevLeft ? 'glide-right' : 'glide-left';
    pill.classList.remove('glide-left', 'glide-right');
    void pill.offsetWidth;
    pill.classList.add(dirClass);
    pill.style.left = `${newLeft}px`;
    pill.style.right = `${newRight}px`;
    prevLeft = newLeft;
  };

  move(true);
  return move;
}

let updateMainTabPill = () => {};
let updateSubTabPill = () => {};

function initTabGlide() {
  updateMainTabPill = createTabGlide('main-tabs-track', 'main-tab-pill', '.tab');
  updateSubTabPill = createTabGlide('subtabs-track', 'subtab-pill', '.subtab');

  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      $(`tab-${btn.dataset.tab}`).classList.add('active');
      updateMainTabPill(false);
      if (btn.dataset.tab === 'live') updateSubTabPill(true);
      updateQuickDockVisibility();
    });
  });

  document.querySelectorAll('.subtab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.subtab').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.subpanel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      $(`subtab-${btn.dataset.subtab}`).classList.add('active');
      updateSubTabPill(false);
    });
  });

  window.addEventListener('resize', () => {
    updateMainTabPill(true);
    updateSubTabPill(true);
  });
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      updateMainTabPill(true);
      updateSubTabPill(true);
    });
  }
}

/* =========================================================
   #5 Skeleton Handoff (Shimmer sweep reveals real content)
   ========================================================= */
function resetSkeleton(wrapId) {
  const wrap = $(wrapId);
  if (!wrap) return;
  clearTimeout(wrap._skelTimer);
  wrap.classList.remove('is-revealing', 'is-ready');
  wrap.classList.add('is-loading');
}

function revealSkeleton(wrapId) {
  const wrap = $(wrapId);
  if (!wrap || wrap.classList.contains('is-ready') || wrap.classList.contains('is-revealing')) return;
  requestAnimationFrame(() => {
    wrap.classList.remove('is-loading');
    wrap.classList.add('is-revealing');
    clearTimeout(wrap._skelTimer);
    wrap._skelTimer = setTimeout(() => {
      wrap.classList.remove('is-revealing');
      wrap.classList.add('is-ready');
    }, 680);
  });
}

/* =========================================================
   #6 Button to Progress
   ========================================================= */
function ensureProgressMarkup(el) {
  if (!el || el._hasProgMarkup) return;
  el.classList.add('btn-prog-host');
  const overlay = document.createElement('span');
  overlay.className = 'btn-prog-overlay';
  overlay.innerHTML = '<span class="btn-prog-track"><span class="btn-prog-fill"></span></span>';
  const status = document.createElement('span');
  status.className = 'btn-prog-status';
  el.appendChild(overlay);
  el.appendChild(status);
  el._hasProgMarkup = true;
}

async function runButtonProgress(el, taskFn, { indeterminate = false } = {}) {
  if (!el) return taskFn(() => {});
  ensureProgressMarkup(el);
  clearTimeout(el._progTimer);
  el.classList.remove('is-prog-ok', 'is-prog-err', 'is-indeterminate');
  el.style.setProperty('--prog', '0.06');
  el.classList.add('is-progress');
  if (indeterminate) el.classList.add('is-indeterminate');

  const statusEl = el.querySelector('.btn-prog-status');
  const setProgress = (val) => {
    el.classList.remove('is-indeterminate');
    el.style.setProperty('--prog', String(Math.max(0.05, Math.min(1, val))));
  };

  try {
    const res = await taskFn(setProgress);
    const failed = res && typeof res === 'object' && res.ok === false;
    setProgress(1);
    await new Promise((r) => setTimeout(r, 140));
    el.classList.remove('is-progress', 'is-indeterminate');
    el.classList.add(failed ? 'is-prog-err' : 'is-prog-ok');
    if (statusEl) statusEl.textContent = failed ? '✕ Falhou' : '✓ Pronto';
    el._progTimer = setTimeout(() => {
      el.classList.remove('is-prog-ok', 'is-prog-err');
      el.style.setProperty('--prog', '0');
    }, 900);
    return res;
  } catch (err) {
    el.classList.remove('is-progress', 'is-indeterminate');
    el.classList.add('is-prog-err');
    if (statusEl) statusEl.textContent = '✕ Erro';
    el._progTimer = setTimeout(() => {
      el.classList.remove('is-prog-err');
      el.style.setProperty('--prog', '0');
    }, 1100);
    throw err;
  }
}

/* =========================================================
   #7 Origin-Aware Menus
   ========================================================= */
function closeAllOriginMenus(exceptId = null) {
  document.querySelectorAll('.origin-menu.open').forEach((menu) => {
    if (exceptId && menu.id === exceptId) return;
    menu.classList.remove('open');
    const wrap = menu.closest('.origin-menu-wrap');
    const trigger = wrap ? wrap.querySelector('[aria-expanded]') : null;
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
  });
  document.querySelectorAll('.neu-select.open').forEach((wrap) => {
    if (exceptId && wrap.dataset.selectId === exceptId) return;
    wrap.classList.remove('open');
    const trigger = wrap.querySelector('.neu-select-trigger');
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
  });
}

function bindOriginMenu(triggerId, menuId) {
  const trigger = $(triggerId);
  const menu = $(menuId);
  if (!trigger || !menu) return;

  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = menu.classList.contains('open');
    closeAllOriginMenus(menuId);
    if (isOpen) {
      menu.classList.remove('open');
      trigger.setAttribute('aria-expanded', 'false');
      return;
    }

    // Compute transform-origin directly from the trigger button center
    menu.classList.add('open');
    const tr = trigger.getBoundingClientRect();
    const mr = menu.getBoundingClientRect();
    const ox = Math.max(0, Math.min(mr.width, (tr.left + tr.width / 2) - mr.left));
    menu.style.transformOrigin = `${ox.toFixed(1)}px 0px`;
    // Replay open transition cleanly from computed origin
    menu.classList.remove('open');
    void menu.offsetWidth;
    menu.classList.add('open');
    trigger.setAttribute('aria-expanded', 'true');
  });

  menu.addEventListener('click', (e) => {
    const item = e.target.closest('.origin-item');
    if (item) closeAllOriginMenus();
  });
}

function initOriginMenus() {
  bindOriginMenu('btn-overlay-menu', 'overlay-menu');
  bindOriginMenu('btn-preset-menu', 'preset-menu');

  document.querySelectorAll('#preset-menu [data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = btn.dataset.preset;
      sendAction({ action: 'set_preset', preset }, `Modalidade: ${preset.toUpperCase()}`);
    });
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.origin-menu-wrap') && !e.target.closest('.neu-select')) {
      closeAllOriginMenus();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeAllOriginMenus();
  });
}

/* =========================================================
   Dark Neumorphism Custom Origin-Aware Selects
   ========================================================= */
function buildSwatchHtml(swatch) {
  if (!swatch) return '';
  const parts = swatch.split('|');
  const c1 = parts[0] || '#1e232e';
  const c2 = parts[1] || c1;
  return `<span class="opt-swatch" style="background:linear-gradient(135deg, ${c1} 50%, ${c2} 50%)" aria-hidden="true"></span>`;
}

function syncOneCustomSelect(sel) {
  const wrap = sel._neuWrap;
  if (!wrap) return;
  const valEl = wrap.querySelector('.neu-select-val');
  const selectedOpt = sel.options[sel.selectedIndex] || sel.options[0];
  if (valEl && selectedOpt) {
    const sw = selectedOpt.dataset.swatch || '';
    valEl.innerHTML = `${buildSwatchHtml(sw)}<span>${escapeHtml(selectedOpt.textContent)}</span>`;
  }
  wrap.querySelectorAll('.neu-select-opt').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.value === sel.value);
  });
}

function syncCustomSelects() {
  document.querySelectorAll('select[data-enhanced="1"]').forEach(syncOneCustomSelect);
}

function enhanceSelects() {
  const WIDTH_CLASSES = ['w-68', 'w-80', 'w-90', 'w-110', 'w-140', 'w-auto'];
  document.querySelectorAll('select').forEach((sel, idx) => {
    if (sel.dataset.enhanced === '1') {
      syncOneCustomSelect(sel);
      return;
    }
    sel.dataset.enhanced = '1';

    const wrap = document.createElement('div');
    wrap.className = 'neu-select';
    wrap.dataset.selectId = sel.id || `neu-sel-${idx}`;
    WIDTH_CLASSES.forEach((cls) => {
      if (sel.classList.contains(cls)) {
        wrap.classList.add(cls);
        sel.classList.remove(cls);
      }
    });

    sel.parentNode.insertBefore(wrap, sel);
    sel.classList.add('sr-native-select');
    sel.tabIndex = -1;
    wrap.appendChild(sel);
    sel._neuWrap = wrap;

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'neu-select-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.innerHTML = `
      <span class="neu-select-val"></span>
      <svg class="neu-select-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
    `;

    const menu = document.createElement('div');
    menu.className = 'neu-select-menu';
    menu.setAttribute('role', 'listbox');

    const opts = Array.from(sel.options);
    opts.forEach((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'neu-select-opt';
      btn.setAttribute('role', 'option');
      btn.dataset.value = opt.value;
      const sw = opt.dataset.swatch || '';
      btn.innerHTML = `
        <span class="neu-select-opt-main">${buildSwatchHtml(sw)}<span>${escapeHtml(opt.textContent)}</span></span>
        <svg class="neu-select-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>
      `;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (sel.value !== opt.value) {
          sel.value = opt.value;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
        syncOneCustomSelect(sel);
        wrap.classList.remove('open');
        trigger.setAttribute('aria-expanded', 'false');
        trigger.focus();
      });
      menu.appendChild(btn);
    });

    wrap.appendChild(trigger);
    wrap.appendChild(menu);

    let focusedIdx = Math.max(0, sel.selectedIndex);
    const setFocused = (nextIdx) => {
      const buttons = Array.from(menu.querySelectorAll('.neu-select-opt'));
      if (!buttons.length) return;
      focusedIdx = (nextIdx + buttons.length) % buttons.length;
      buttons.forEach((b, i) => b.classList.toggle('focused', i === focusedIdx));
      buttons[focusedIdx].scrollIntoView({ block: 'nearest' });
    };

    const openMenu = () => {
      closeAllOriginMenus(wrap.dataset.selectId);
      const rect = trigger.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const estHeight = Math.min(268, opts.length * 36 + 16);
      const openUp = spaceBelow < estHeight && rect.top > estHeight * 0.65;
      menu.classList.toggle('open-up', openUp);

      menu.style.transformOrigin = openUp ? 'bottom center' : 'top center';
      wrap.classList.remove('open');
      void menu.offsetWidth;
      wrap.classList.add('open');
      trigger.setAttribute('aria-expanded', 'true');
      focusedIdx = Math.max(0, sel.selectedIndex);
      setFocused(focusedIdx);
    };

    const closeMenu = () => {
      wrap.classList.remove('open');
      trigger.setAttribute('aria-expanded', 'false');
    };

    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      if (wrap.classList.contains('open')) closeMenu();
      else openMenu();
    });

    trigger.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (!wrap.classList.contains('open')) openMenu();
        else setFocused(focusedIdx + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (!wrap.classList.contains('open')) openMenu();
        else setFocused(focusedIdx - 1);
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (!wrap.classList.contains('open')) {
          openMenu();
        } else {
          const btn = menu.querySelectorAll('.neu-select-opt')[focusedIdx];
          if (btn) btn.click();
        }
      } else if (e.key === 'Escape') {
        closeMenu();
      }
    });

    sel.addEventListener('change', () => syncOneCustomSelect(sel));
    syncOneCustomSelect(sel);
  });
}

/* =========================================================
   #8 Search Expand
   ========================================================= */
function initSearchExpand() {
  document.querySelectorAll('.search-expand').forEach((wrap) => {
    const key = wrap.dataset.search;
    const trigger = wrap.querySelector('.search-trigger');
    const input = wrap.querySelector('input');
    if (!trigger || !input) return;

    trigger.addEventListener('click', () => {
      if (wrap.classList.contains('open') && !input.value.trim()) {
        wrap.classList.remove('open');
        input.blur();
      } else {
        wrap.classList.add('open');
        setTimeout(() => input.focus(), 60);
      }
    });

    input.addEventListener('input', () => {
      searchFilters[key] = input.value.trim().toLowerCase();
      if (key === 'events') renderEventsList();
      if (key === 'teams') renderSavedTeams();
      if (key === 'sponsors') renderSponsorsList();
    });

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        input.value = '';
        searchFilters[key] = '';
        if (key === 'events') renderEventsList();
        if (key === 'teams') renderSavedTeams();
        if (key === 'sponsors') renderSponsorsList();
        wrap.classList.remove('open');
        input.blur();
      }
    });

    input.addEventListener('blur', () => {
      if (!input.value.trim()) wrap.classList.remove('open');
    });
  });
}

/* =========================================================
   #9 Velocity Tilt Sliders
   ========================================================= */
function initVelocitySlider(wrapId, inputId, bubbleId, formatLabel, { onCommit, onDragState } = {}) {
  const wrap = $(wrapId);
  const input = $(inputId);
  const bubble = $(bubbleId);
  if (!wrap || !input || !bubble) return () => {};

  const min = parseFloat(input.min || '0');
  const max = parseFloat(input.max || '100');
  let lastX = null;
  let lastT = 0;
  let targetTilt = 0;
  let currentTilt = 0;
  let rafId = null;

  const syncVisual = () => {
    const val = parseFloat(input.value);
    const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
    wrap.style.setProperty('--pct', `${pct.toFixed(2)}%`);
    bubble.textContent = formatLabel(val);
  };

  const animateTilt = () => {
    currentTilt += (targetTilt - currentTilt) * 0.22;
    targetTilt *= 0.86;
    if (Math.abs(currentTilt) < 0.08 && Math.abs(targetTilt) < 0.08) {
      currentTilt = 0;
      targetTilt = 0;
      wrap.style.setProperty('--tilt', '0deg');
      rafId = null;
      return;
    }
    wrap.style.setProperty('--tilt', `${currentTilt.toFixed(2)}deg`);
    rafId = requestAnimationFrame(animateTilt);
  };

  const kickTilt = (clientX) => {
    const now = performance.now();
    if (lastX !== null && now > lastT) {
      const vx = (clientX - lastX) / Math.max(8, now - lastT); // px / ms
      targetTilt = Math.max(-22, Math.min(22, -vx * 18));
      if (!rafId) rafId = requestAnimationFrame(animateTilt);
    }
    lastX = clientX;
    lastT = now;
  };

  input.addEventListener('pointerdown', (e) => {
    wrap.classList.add('is-dragging');
    lastX = e.clientX;
    lastT = performance.now();
    if (onDragState) onDragState(true);
  });

  input.addEventListener('pointermove', (e) => {
    if (!wrap.classList.contains('is-dragging')) return;
    kickTilt(e.clientX);
  });

  const endDrag = () => {
    if (!wrap.classList.contains('is-dragging')) return;
    wrap.classList.remove('is-dragging');
    lastX = null;
    targetTilt = 0;
    if (!rafId) rafId = requestAnimationFrame(animateTilt);
    if (onDragState) onDragState(false);
  };

  input.addEventListener('pointerup', endDrag);
  input.addEventListener('pointercancel', endDrag);
  window.addEventListener('pointerup', endDrag);

  input.addEventListener('input', syncVisual);
  if (onCommit) {
    input.addEventListener('change', () => onCommit(parseFloat(input.value)));
  }

  syncVisual();
  return syncVisual;
}

let syncScaleSlider = () => {};
let syncPossSlider = () => {};

/* =========================================================
   Smart Quick-Dock Visibility (only on scroll or other tabs)
   ========================================================= */
function updateQuickDockVisibility() {
  const dock = $('quick-dock');
  if (!dock) return;
  const activeTab = document.querySelector('.tab.active')?.dataset?.tab || 'live';
  const shouldShow = activeTab !== 'live' || window.scrollY > 240;
  dock.classList.toggle('dock-hidden', !shouldShow);
  document.body.classList.toggle('dock-visible', shouldShow);
}
window.addEventListener('scroll', updateQuickDockVisibility, { passive: true });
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

$('pgm-iframe').addEventListener('load', () => {
  const iframe = $('pgm-iframe');
  if (iframe.src && iframe.src.includes('/overlay')) {
    resizePgmIframe();
    setTimeout(() => revealSkeleton('pgm-skel-wrap'), 180);
  }
});

$('btn-pgm-toggle').onclick = () => {
  const drawer = $('pgm-drawer');
  const opening = drawer.classList.contains('hidden');
  if (opening) {
    resetSkeleton('pgm-skel-wrap');
    drawer.classList.remove('hidden');
    $('pgm-iframe').src = '/overlay';
    setTimeout(resizePgmIframe, 20);
  } else {
    closePgmDrawer();
  }
};
$('btn-pgm-close').onclick = closePgmDrawer;
window.addEventListener('resize', resizePgmIframe);

/* =========================================================
   Clock Loop (only mutates DOM when mm:ss changes)
   ========================================================= */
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

/* =========================================================
   Smart Player Lists & Chips
   ========================================================= */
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

/* =========================================================
   On-Air Pills
   ========================================================= */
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

/* =========================================================
   Filtered List Renderers
   ========================================================= */
function renderEventsList() {
  if (!state) return;
  const q = searchFilters.events;
  const list = (state.events || []).slice().reverse().filter((e) => {
    if (!q) return true;
    const tName = e.team === 'home' ? state.home.short_name : state.away.short_name;
    const hay = `${e.minute} ${tName} ${eventLabel(e.kind)} ${e.player_name || ''} ${e.player_out_name || ''}`.toLowerCase();
    return hay.includes(q);
  });

  $('events-list').innerHTML = list.map((e) => {
    const tName = e.team === 'home' ? state.home.short_name : state.away.short_name;
    const desc = e.kind === 'substitution'
      ? `Substituição: Entra ${escapeHtml(e.player_name)} / Sai ${escapeHtml(e.player_out_name || '-')}`
      : `${eventLabel(e.kind)}: ${escapeHtml(e.player_name)}`;
    return `
      <div class="list-item">
        <span><strong>${e.minute}'</strong> [${escapeHtml(tName)}] ${desc}</span>
        <button type="button" class="btn btn-xs btn-danger btn-hold" data-hold-ms="650" data-hold-action="delete_event" data-hold-id="${e.id}" title="Segure para remover evento">×</button>
      </div>
    `;
  }).join('') || `<div class="muted">${q ? 'Nenhum evento encontrado para este filtro.' : 'Nenhum evento registrado ainda.'}</div>`;
}

function renderSponsorsList() {
  if (!state) return;
  const q = searchFilters.sponsors;
  const list = (state.sponsors.sponsors || []).filter((sp) => {
    if (!q) return true;
    return `${sp.name} ${sp.tier} ${sp.tagline || ''}`.toLowerCase().includes(q);
  });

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
          <button type="button" class="btn btn-xs btn-danger btn-hold" data-hold-ms="650" data-hold-action="delete_sponsor" data-hold-id="${sp.id}" title="Segure para remover patrocinador">×</button>
        </div>
      </div>
    `;
  }).join('') || `<div class="muted">${q ? 'Nenhum patrocinador encontrado.' : 'Nenhum patrocinador cadastrado. Adicione uma logo acima!'}</div>`;
}

function renderSavedTeams() {
  const q = searchFilters.teams;
  const list = savedTeams.filter((t) => {
    if (!q) return true;
    return `${t.name} ${t.short_name}`.toLowerCase().includes(q);
  });

  $('saved-teams-list').innerHTML = list.map((t) => `
    <div class="list-item">
      <div class="row">
        ${t.logo_url ? `<img src="${t.logo_url}" />` : ''}
        <strong>${escapeHtml(t.name)} (${escapeHtml(t.short_name)})</strong>
      </div>
      <div class="row">
        <button class="btn btn-xs btn-accent" onclick="loadTeamToSide('${t.id}','home')">→ Casa</button>
        <button class="btn btn-xs btn-accent" onclick="loadTeamToSide('${t.id}','away')">→ Visitante</button>
        <button type="button" class="btn btn-xs btn-danger btn-hold" data-hold-ms="650" data-hold-action="delete_team" data-hold-id="${t.id}" title="Segure para remover time">×</button>
      </div>
    </div>
  `).join('') || `<div class="muted">${q ? 'Nenhum time encontrado para este filtro.' : 'Nenhum time salvo ainda.'}</div>`;
}

/* =========================================================
   Main State Render
   ========================================================= */
function renderAll(canUndo, canRedo) {
  if (!state) return;

  $('preset-badge').textContent = state.preset.toUpperCase();
  const presetLabel = $('preset-menu-label');
  if (presetLabel) presetLabel.textContent = PRESET_LABELS[state.preset] || state.preset.toUpperCase();
  document.querySelectorAll('#preset-menu [data-preset]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.preset === state.preset);
  });

  $('btn-undo').disabled = !canUndo;
  $('btn-redo').disabled = !canRedo;

  renderOnAirPills();

  // Scoreboard + team accent pills & logos
  const homeBar = $('home-accent-bar');
  const awayBar = $('away-accent-bar');
  if (homeBar) {
    homeBar.style.background = state.home.primary_color;
    homeBar.style.boxShadow = `0 0 12px ${state.home.primary_color}66`;
  }
  if (awayBar) {
    awayBar.style.background = state.away.primary_color;
    awayBar.style.boxShadow = `0 0 12px ${state.away.primary_color}66`;
  }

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

  // Clock running visual feedback (preserve .mag-content inside #btn-clock-toggle!)
  const isRunning = !!state.clock.running;
  const toggleBtn = $('btn-clock-toggle');
  const nextRunningAttr = isRunning ? '1' : '0';
  if (toggleBtn.dataset.running !== nextRunningAttr) {
    toggleBtn.dataset.running = nextRunningAttr;
    toggleBtn.innerHTML = isRunning
      ? '<span class="mag-content"><i data-lucide="pause"></i> Pausar <kbd>Espaço</kbd></span>'
      : '<span class="mag-content"><i data-lucide="play"></i> Iniciar <kbd>Espaço</kbd></span>';
    const dockBtn = $('dock-clock-toggle');
    if (dockBtn) {
      dockBtn.innerHTML = isRunning
        ? '<i data-lucide="pause"></i> Pausar <kbd>Espaço</kbd>'
        : '<i data-lucide="play"></i> Iniciar <kbd>Espaço</kbd>';
      dockBtn.classList.toggle('btn-tint-warn', isRunning);
      dockBtn.classList.toggle('btn-tint-accent', !isRunning);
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
  sbDockBtn.classList.toggle('btn-tint-accent', sbOn);
  sbDockBtn.classList.toggle('btn-ghost', !sbOn);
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

  // Events list (filtered)
  renderEventsList();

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

  // Stats + Possession Velocity Slider
  const st = state.stats;
  if (!draggingPossession) {
    $('stat-poss-slider').value = st.home_possession;
    syncPossSlider();
  }
  $('poss-home-label').textContent = `${state.home.short_name} ${st.home_possession}%`;
  $('poss-away-label').textContent = `${100 - st.home_possession}% ${state.away.short_name}`;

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
    syncScaleSlider();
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

  syncCustomSelects();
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
      <label class="file-btn btn-prog-host" id="tf-${side}-logo-btn">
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
    const file = ev.target.files[0];
    if (!file) return;
    await runButtonProgress($(`tf-${side}-logo-btn`), async (setProgress) => {
      const url = await uploadFile(file, setProgress);
      const updated = { ...state[side], logo_url: url };
      await sendAction({ action: 'update_team', team: side, data: updated }, 'Escudo atualizado');
    });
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

window.toggleSponsorActive = (id) => {
  const sp = (state.sponsors.sponsors || []).find((x) => x.id === id);
  if (!sp) return;
  sendAction({ action: 'upsert_sponsor', sponsor: { ...sp, active: !sp.active } });
};

/* =========================================================
   Saved Teams DB
   ========================================================= */
async function loadSavedTeams() {
  try {
    const res = await fetch('/api/teams');
    if (res.ok) {
      savedTeams = await res.json();
      renderSavedTeams();
    }
  } finally {
    revealSkeleton('teams-skel-wrap');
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

/* =========================================================
   Event Bindings
   ========================================================= */
$('btn-undo').onclick = () => sendAction({ action: 'undo' }, 'Ação desfeita');
$('btn-redo').onclick = () => sendAction({ action: 'redo' }, 'Ação refeita');
$('btn-swap').onclick = () => sendAction({ action: 'swap_teams' }, 'Lados invertidos');
$('btn-clock-toggle').onclick = () => sendAction({ action: 'clock_toggle' });
$('dock-clock-toggle').onclick = () => sendAction({ action: 'clock_toggle' });
$('dock-scorebug-toggle').onclick = () => {
  if (!state) return;
  const next = !state.overlay.scorebug_visible;
  sendAction({ action: 'update_overlay', overlay: { ...state.overlay, scorebug_visible: next } }, next ? 'Placar exibido no OBS' : 'Placar ocultado no OBS');
};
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
  const file = e.target.files[0];
  if (!file) return;
  await runButtonProgress($('sp-logo-btn'), async (setProgress) => {
    const url = await uploadFile(file, setProgress);
    $('sp-logo-url').value = url;
    $('sp-logo-label').textContent = file.name.length > 16 ? file.name.slice(0, 14) + '…' : file.name;
    $('sp-logo-preview').src = url;
    $('sp-logo-preview').classList.remove('hidden');
  });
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
  const file = e.target.files[0];
  if (!file) return;
  await runButtonProgress($('channel-logo-btn'), async (setProgress) => {
    const url = await uploadFile(file, setProgress);
    await sendAction({ action: 'update_overlay', overlay: { ...state.overlay, channel_logo_url: url } }, 'Logo do canal atualizada');
  });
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

// OBS (#6 Button to Progress)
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
$('btn-obs-test').onclick = () => {
  $('obs-status').textContent = 'Testando conexão com OBS...';
  runButtonProgress($('btn-obs-test'), async () => {
    const res = await fetch('/api/obs/test', { method: 'POST', headers: authHeaders() });
    const data = await res.json();
    $('obs-status').textContent = data.ok ? 'Conectado ao OBS WebSocket!' : `Erro: ${data.error}`;
    showToast(data.ok ? 'OBS conectado!' : data.error, !data.ok);
    return data;
  }, { indeterminate: true });
};
$('btn-obs-replay').onclick = () => {
  runButtonProgress($('btn-obs-replay'), async () => {
    const res = await fetch('/api/obs/replay', { method: 'POST', headers: authHeaders() });
    const data = await res.json();
    $('obs-status').textContent = data.ok ? 'Replay salvo no OBS!' : `Erro: ${data.error}`;
    showToast(data.ok ? 'Replay salvo no OBS!' : data.error, !data.ok);
    return data;
  }, { indeterminate: true });
};

/* =========================================================
   Keyboard Shortcuts
   ========================================================= */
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
  try {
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
  } finally {
    revealSkeleton('net-skel-wrap');
  }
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
      if (!hasRevealedLive) {
        hasRevealedLive = true;
        revealSkeleton('live-skel-wrap');
        setTimeout(() => updateSubTabPill(true), 40);
      }
    }
  };
}

/* =========================================================
   Bootstrap
   ========================================================= */
if (window.lucide) lucide.createIcons();
initTauriWindow();
initToggleSquash();
initHoldToConfirm();
initMagneticButtons();
initTabGlide();
initOriginMenus();
enhanceSelects();
initSearchExpand();
syncScaleSlider = initVelocitySlider('cfg-scale-slider', 'cfg-scale', 'cfg-scale-bubble', (v) => `${v.toFixed(2)}x`);
syncPossSlider = initVelocitySlider(
  'poss-vel-slider',
  'stat-poss-slider',
  'stat-poss-bubble',
  (v) => `${Math.round(v)}% / ${100 - Math.round(v)}%`,
  {
    onDragState: (dragging) => { draggingPossession = dragging; },
    onCommit: (v) => {
      if (!state) return;
      const target = Math.round(v);
      const delta = target - state.stats.home_possession;
      if (delta !== 0) {
        sendAction({ action: 'adjust_stat', field: 'home_possession', delta });
      }
    },
  }
);
loadServerInfo();
loadSavedTeams();
updateQuickDockVisibility();
connectWs();
