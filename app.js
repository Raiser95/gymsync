'use strict';
/* ================= DADOS ================= */
const LS_KEY = 'gymsync:data';
const LS_SESSION = 'gymsync:session';
const GIST_FILE = 'gymsync.json';
const $ = id => document.getElementById(id);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// Ficha padrão, tutoriais e SVGs: ver workouts.js (ROUTINE_VERSION, defaultRoutine, resolveExerciseInfo)
let state = load();
function load() {
  try {
    const d = JSON.parse(localStorage.getItem(LS_KEY));
    if (d && d.routine) {
      d.history = d.history || [];
      d.settings = d.settings || { token: '', gistId: '' };
      d.exerciseUnits = d.exerciseUnits || {};
      // Migração: ficha antiga -> nova ficha padrão (histórico e ajustes são preservados)
      if ((d.routineVersion || 1) < ROUTINE_VERSION) {
        d.routine = defaultRoutine();
        d.routineVersion = ROUTINE_VERSION;
        d.updatedAt = Date.now();
        localStorage.setItem(LS_KEY, JSON.stringify(d));
      }
      return d;
    }
  } catch (e) { }
  return { routine: defaultRoutine(), routineVersion: ROUTINE_VERSION, history: [], settings: { token: '', gistId: '' }, exerciseUnits: {}, updatedAt: 0 };
}
function save(touch = true) {
  if (touch) state.updatedAt = Date.now();
  localStorage.setItem(LS_KEY, JSON.stringify(state));
}

let session = (() => { try { return JSON.parse(localStorage.getItem(LS_SESSION)); } catch (e) { return null; } })();
function saveSession() {
  if (session) localStorage.setItem(LS_SESSION, JSON.stringify(session));
  else localStorage.removeItem(LS_SESSION);
}
let currentDay = session ? session.day : 'A';
let currentTab = 'treino';

/* ================= PLANO SEMANAL (3 ou 4 dias) ================= */
const planDays = () => state.settings.daysPerWeek === 4 ? 4 : 3;           // padrão: 3 dias (A, B, C)
const exActive = e => !e.modes || e.modes.includes(String(planDays()));
const dayActive = k => { const d = state.routine[k]; return !!d && (!d.modes || d.modes.includes(String(planDays()))); };
const activeDays = () => Object.keys(state.routine).filter(dayActive);
const dayExercises = k => state.routine[k].exercises.filter(exActive);
const dayTitle = k => { const d = state.routine[k]; return planDays() === 4 && d.title4 ? d.title4 : d.title; };
if (!session && !dayActive(currentDay)) currentDay = 'A';

/* ================= HELPERS ================= */
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDur = ms => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map(n => String(n).padStart(2, '0')).join(':');
};
const fmtNum = n => (Math.round(n * 100) / 100).toLocaleString('pt-BR');

/* ---------- Descanso ---------- */
// 120 -> "2min", 150 -> "2min30", 90 -> "90s"
const fmtRest = sec => sec >= 120 ? `${Math.floor(sec / 60)}min${sec % 60 ? String(sec % 60).padStart(2, '0') : ''}` : `${sec}s`;
// aceita número (segundos) ou texto legado ("2min", "90s", "2min30")
function parseRest(v) {
  if (typeof v === 'number') return v;
  const m = String(v || '').match(/^(?:(\d+)\s*min)?\s*(\d+)?\s*s?$/i);
  if (!m || (!m[1] && !m[2])) return 0;
  return m[1] ? (+m[1]) * 60 + (+m[2] || 0) : +m[2];
}
const restOf = (e, base) => e.restSeconds ?? (e.rest ? parseRest(e.rest) : (base?.restSeconds ?? 0));
const restTextOf = (e, base) => e.restLabel || base?.restLabel || (restOf(e, base) ? fmtRest(restOf(e, base)) : '');

let restEnd = 0, restDone = false, restHideAt = 0;
function startRest(sec) {
  if (!sec) return;
  restEnd = Date.now() + sec * 1000; restDone = false;
  $('restBar').classList.remove('hidden'); renderRest();
}
function stopRest() { restEnd = 0; restDone = false; $('restBar').classList.add('hidden'); }
function renderRest() {
  if (!restEnd) return;
  const left = Math.ceil((restEnd - Date.now()) / 1000);
  const t = $('restTime');
  if (left > 0) {
    t.textContent = String(Math.floor(left / 60)).padStart(2, '0') + ':' + String(left % 60).padStart(2, '0');
    t.classList.remove('animate-pulse');
  } else if (!restDone) {
    restDone = true; restHideAt = Date.now() + 6000;
    if (session) notifyUser('Descanso finalizado', 'Próximo: ' + session.exercises[currentExIdx()].name, 'gs-rest');
    t.textContent = 'Pronto!'; t.classList.add('animate-pulse');
    if (navigator.vibrate) navigator.vibrate([200, 100, 200]); // sem áudio: não interrompe a música
  } else if (Date.now() > restHideAt) stopRest();
}
setInterval(renderRest, 500);
$('rest15').onclick = () => {
  if (!restEnd) return;
  restEnd = Math.max(restEnd, Date.now()) + 15000; restDone = false; renderRest();
};
$('restSkip').onclick = stopRest;

/* ---------- Cardio (Bike ergométrica) ---------- */
const cardioDraft = {}; // ajustes pré-sessão por dia (minutos / ativado hoje)
function baseCardio(dayKey) {
  return state.routine[dayKey]?.cardio || { type: 'Bike ergométrica', timing: 'Pós-treino', minutes: 20, intensity: 'Moderado 6-7/10' };
}
function getCardioDraft(dayKey) {
  const b = baseCardio(dayKey);
  if (!cardioDraft[dayKey]) cardioDraft[dayKey] = { enabled: true, targetMin: b.minutes };
  return { ...b, ...cardioDraft[dayKey] };
}
function makeSessionCardio(dayKey) {
  const d = getCardioDraft(dayKey);
  const min = Math.max(1, Math.min(180, Math.round(d.targetMin || d.minutes || 20)));
  return {
    type: d.type, timing: d.timing, intensity: d.intensity,
    enabled: d.enabled !== false, targetMin: min,
    running: false, startedAt: 0, endAt: 0, remSec: min * 60, elapsedSec: 0,
    done: false, doneMin: 0
  };
}
function ensureSessionCardio() {
  if (session && !session.cardio) { session.cardio = makeSessionCardio(session.day); saveSession(); }
  return session?.cardio || null;
}
function bikeElapsedSec(c) {
  if (!c) return 0;
  return c.elapsedSec + (c.running && c.startedAt ? Math.max(0, Math.round((Date.now() - c.startedAt) / 1000)) : 0);
}
function bikeRemSec(c) {
  if (!c) return 0;
  return c.running ? Math.max(0, Math.ceil((c.endAt - Date.now()) / 1000)) : Math.max(0, c.remSec || 0);
}
let bikeFlashUntil = 0;
function startBike() {
  if (!session) startSession();
  const c = ensureSessionCardio(); if (!c) return;
  c.enabled = true; c.done = false;
  if (c.remSec <= 0) { c.remSec = c.targetMin * 60; c.elapsedSec = 0; }
  c.running = true; c.startedAt = Date.now(); c.endAt = Date.now() + c.remSec * 1000;
  bikeFlashUntil = 0;
  saveSession(); renderTreino(); renderBike();
}
function pauseBike() {
  const c = ensureSessionCardio(); if (!c || !c.running) return;
  c.elapsedSec = bikeElapsedSec(c);
  c.remSec = bikeRemSec(c);
  c.running = false; c.startedAt = 0; c.endAt = 0;
  saveSession(); renderTreino(); renderBike();
}
function completeBike(customMin) {
  if (!session) return;
  const c = ensureSessionCardio(); if (!c) return;
  if (c.running) { c.elapsedSec = bikeElapsedSec(c); c.running = false; c.startedAt = 0; c.endAt = 0; }
  const autoMin = c.elapsedSec >= 30 ? Math.max(1, Math.round(c.elapsedSec / 60)) : c.targetMin;
  c.enabled = true; c.done = true; c.remSec = 0;
  c.doneMin = Math.max(1, Math.round(customMin || autoMin || c.targetMin));
  bikeFlashUntil = Date.now() + 4000;
  saveSession(); renderTreino(); renderBike();
}
function resetBike() {
  const c = ensureSessionCardio(); if (!c) return;
  c.running = false; c.startedAt = 0; c.endAt = 0; c.elapsedSec = 0;
  c.remSec = c.targetMin * 60; c.done = false; c.doneMin = 0; bikeFlashUntil = 0;
  saveSession(); renderTreino(); renderBike();
}
function setCardioMinutes(dayKey, newMin) {
  const m = Math.max(1, Math.min(180, Math.round(newMin || 1)));
  if (session && session.day === dayKey) {
    const c = ensureSessionCardio();
    const diffSec = (m - c.targetMin) * 60;
    c.targetMin = m;
    if (c.done) c.doneMin = m;
    else if (c.running) { c.remSec = Math.max(5, bikeRemSec(c) + diffSec); c.endAt = Date.now() + c.remSec * 1000; }
    else c.remSec = Math.max(0, c.elapsedSec > 0 ? c.remSec + diffSec : m * 60);
    saveSession();
  } else {
    getCardioDraft(dayKey);
    cardioDraft[dayKey].targetMin = m;
  }
  renderTreino(); renderBike();
}
function toggleCardioEnabled(dayKey) {
  if (session && session.day === dayKey) {
    const c = ensureSessionCardio();
    if (c.running) pauseBike();
    c.enabled = !c.enabled;
    if (!c.enabled) { c.done = false; bikeFlashUntil = 0; }
    saveSession();
  } else {
    const d = getCardioDraft(dayKey);
    cardioDraft[dayKey].enabled = !d.enabled;
  }
  renderTreino(); renderBike();
}
function renderBike() {
  const bar = $('bikeBar'); if (!bar) return;
  const c = session ? ensureSessionCardio() : null;
  if (!c || !c.enabled) { bar.classList.add('hidden'); return; }
  if (c.running) {
    const left = bikeRemSec(c);
    if (left <= 0) {
      c.elapsedSec = bikeElapsedSec(c);
      c.running = false; c.startedAt = 0; c.endAt = 0; c.remSec = 0;
      c.done = true; c.doneMin = c.targetMin;
      bikeFlashUntil = Date.now() + 6000;
      saveSession();
      if (navigator.vibrate) navigator.vibrate([250, 120, 250]); // sem áudio: não pausa Spotify no iPhone
      notifyUser('Bike concluída! 🚴', `${c.doneMin} min de ${c.type} finalizados.`, 'gs-bike');
      renderTreino();
    }
  }
  const showBar = c.running || (c.elapsedSec > 0 && !c.done) || (c.done && Date.now() < bikeFlashUntil);
  bar.classList.toggle('hidden', !showBar);
  if (!showBar) return;
  const t = $('bikeTime');
  if (c.done) {
    t.textContent = 'Concluída! ✓';
  } else {
    const left = bikeRemSec(c);
    t.textContent = String(Math.floor(left / 60)).padStart(2, '0') + ':' + String(left % 60).padStart(2, '0');
  }
  $('bikeToggle').textContent = c.running ? 'Pausar' : 'Retomar';
  $('bikeToggle').classList.toggle('hidden', c.done);
  $('bikePlus5').classList.toggle('hidden', c.done);
  $('bikeDoneBtn').classList.toggle('hidden', c.done);
}
setInterval(renderBike, 500);
$('bikePlus5').onclick = () => { if (session) setCardioMinutes(session.day, ensureSessionCardio().targetMin + 5); };
$('bikeToggle').onclick = () => { if (!session) return; ensureSessionCardio().running ? pauseBike() : startBike(); };
$('bikeDoneBtn').onclick = () => completeBike();

/** Preferência de unidade por exercício ('kg' vs 'plates' + peso por placa em kg). */
const DEFAULT_PLATE_KG = 5;
function unitCfg(name) {
  state.exerciseUnits = state.exerciseUnits || {};
  const u = state.exerciseUnits[name];
  return {
    unitMode: u?.unitMode === 'plates' ? 'plates' : 'kg',
    plateWeightKg: u?.plateWeightKg > 0 ? u.plateWeightKg : DEFAULT_PLATE_KG
  };
}
const isPlates = name => unitCfg(name).unitMode === 'plates';
const plateKgOf = name => unitCfg(name).plateWeightKg;
const kgToPlates = (kg, pw) => (kg > 0 && pw > 0 ? Math.max(1, Math.round(kg / pw)) : 0);

function setUnitMode(name, mode) {
  const next = mode === 'plates' ? 'plates' : 'kg';
  const cur = unitCfg(name);
  if (cur.unitMode === next) return;
  state.exerciseUnits[name] = { unitMode: next, plateWeightKg: cur.plateWeightKg, updatedAt: Date.now() };
  save(false);
  // Se o exercício estiver na sessão ativa, converte as séries na hora
  if (session) {
    const pw = cur.plateWeightKg;
    session.exercises.filter(e => e.name === name).forEach(e => {
      e.sets.forEach(s => {
        if (next === 'plates') {
          s.p = kgToPlates(s.w, pw);
          s.w = +(s.p * pw).toFixed(2);
        } else {
          if (typeof s.p === 'number') s.w = +(s.p * pw).toFixed(2);
          delete s.p;
        }
      });
    });
    saveSession();
  }
  renderTreino();
}

function setPlateWeight(name, newKg) {
  const kg = Math.max(0.5, Math.min(250, +(parseFloat(String(newKg).replace(',', '.')) || DEFAULT_PLATE_KG).toFixed(2)));
  const cur = unitCfg(name);
  state.exerciseUnits[name] = { unitMode: cur.unitMode, plateWeightKg: kg, updatedAt: Date.now() };
  save(false);
  // Mantém o nº da placa na sessão ativa e atualiza o equivalente em kg
  if (session && cur.unitMode === 'plates') {
    session.exercises.filter(e => e.name === name).forEach(e => {
      e.sets.forEach(s => {
        const p = typeof s.p === 'number' ? s.p : kgToPlates(s.w, cur.plateWeightKg);
        s.p = p;
        s.w = +(p * kg).toFixed(2);
      });
    });
    saveSession();
  }
  renderTreino();
}

/** Última sessão que contém o exercício -> melhor série (maior carga). */
function lastRecord(name) {
  for (let i = state.history.length - 1; i >= 0; i--) {
    const h = state.history[i];
    const e = h.exercises.find(x => x.name === name);
    if (e) {
      const done = e.sets.filter(s => s.w > 0 || s.r > 0 || (s.p || 0) > 0);
      if (!done.length) continue;
      const best = done.reduce((a, b) => (b.w > a.w || (b.w === a.w && b.r > a.r)) ? b : a);
      return { w: best.w, r: best.r, p: best.p, sets: done };
    }
  }
  return null;
}
function fmtLastBadge(name, last) {
  if (!last) return 'Sem registro';
  if (isPlates(name)) {
    const pl = typeof last.p === 'number' && last.p > 0 ? last.p : kgToPlates(last.w, plateKgOf(name));
    return `Último: Placa ${pl} x ${last.r} reps`;
  }
  return `Último: ${fmtNum(last.w)}kg x ${last.r} reps`;
}
const sortedHistory = () => [...state.history].sort((a, b) => a.start - b.start);
function histAsc() { state.history.sort((a, b) => a.start - b.start); }

// warmup=true: insere 1 série leve (warm) no início: ~50% da melhor carga anterior, 10 reps.
// Séries de aquecimento nunca vão para o histórico, volume ou PRs.
function makeSets(name, count, warmup) {
  const last = lastRecord(name);
  const plates = isPlates(name);
  const pw = plateKgOf(name);
  const sets = Array.from({ length: count }, (_, i) => {
    const ls = last && (last.sets[i] || last.sets[last.sets.length - 1]);
    if (plates) {
      const p = ls ? (typeof ls.p === 'number' && ls.p > 0 ? ls.p : kgToPlates(ls.w, pw)) : 0;
      return { w: +(p * pw).toFixed(2), p, r: ls ? ls.r : 0, done: false };
    }
    return { w: ls ? ls.w : 0, r: ls ? ls.r : 0, done: false };
  });
  if (warmup) {
    if (plates) {
      const bestP = last ? (typeof last.p === 'number' && last.p > 0 ? last.p : kgToPlates(last.w, pw)) : 0;
      const wp = bestP > 0 ? Math.max(1, Math.round(bestP * 0.5)) : 0;
      sets.unshift({ w: +(wp * pw).toFixed(2), p: wp, r: 10, done: false, warm: true });
    } else {
      sets.unshift({ w: last ? Math.round(last.w * 0.5 / 2.5) * 2.5 : 0, r: 10, done: false, warm: true });
    }
  }
  return sets;
}
const validSets = e => e.sets.filter(s => !s.warm);

/* ================= TABS ================= */
function showTab(t) {
  currentTab = t;
  ['treino', 'progresso', 'ajustes'].forEach(x => $('tab-' + x).classList.toggle('hidden', x !== t));
  document.querySelectorAll('.navbtn').forEach(b => {
    const on = b.dataset.tab === t;
    b.classList.toggle('text-lime-400', on);
    b.classList.toggle('text-zinc-400', !on);
  });
  if (t === 'progresso') renderProgress();
  if (t === 'ajustes') fillSettingsForm();
}
document.querySelectorAll('.navbtn').forEach(b => b.onclick = () => showTab(b.dataset.tab));

/* ================= TREINO ================= */
function renderDayTabs() {
  const days = activeDays();
  $('dayTabs').style.gridTemplateColumns = `repeat(${days.length}, minmax(0, 1fr))`;
  document.querySelectorAll('#modeSeg button').forEach(b => {
    const on = +b.dataset.mode === planDays();
    b.classList.toggle('bg-lime-400', on); b.classList.toggle('text-black', on);
    b.classList.toggle('bg-zinc-900', !on); b.classList.toggle('text-zinc-300', !on);
    b.disabled = !!session; b.classList.toggle('opacity-50', !!session);
  });
  $('dayTabs').innerHTML = days.map(k => {
    const on = k === currentDay;
    const locked = session && session.day !== k;
    return `<button data-day="${k}" ${locked ? 'disabled' : ''} class="btn py-3 rounded-xl font-extrabold text-lg border ${on ? 'bg-lime-400 text-black border-lime-400' : 'bg-zinc-900 text-white border-zinc-700'} ${locked ? 'opacity-30' : ''}">${k}</button>`;
  }).join('');
  $('dayTabs').querySelectorAll('button').forEach(b => b.onclick = () => { currentDay = b.dataset.day; renderTreino(); });
}

function renderTreino() {
  renderDayTabs();
  if (!session && !dayActive(currentDay)) currentDay = 'A';
  const day = state.routine[currentDay];
  const exs = dayExercises(currentDay);
  const active = session && session.day === currentDay;
  if (active) ensureSessionCardio();
  const cView = active ? session.cardio : getCardioDraft(currentDay);
  const muscMin = estimateMinutes(exs, 0);
  const bikeMin = cView.enabled ? cView.targetMin : 0;
  const warms = exs.filter(e => e.warmup).length;
  $('dayTitle').textContent = `Treino ${currentDay} — ${active && session.title ? session.title : dayTitle(currentDay)}`;
  $('dayMeta').textContent = `≈ ${muscMin + bikeMin} min${bikeMin ? ` (${muscMin} musc. + ${bikeMin} bike)` : ''} · ${exs.length} exercícios · ${exs.reduce((n, e) => n + e.sets, 0)} séries válidas${warms ? ` · ${warms} aquec.` : ''}`;
  const list = active ? session.exercises : exs.map(e => ({ baseId: e.id, name: e.name, sets: null, target: e.sets, reps: e.reps, restSeconds: e.restSeconds, restLabel: e.restLabel, warmup: !!e.warmup }));
  viewList = list;
  if (!session) stopRest();

  $('exercises').innerHTML = list.map((e, ei) => {
    const base = day.exercises.find(x => x.id === e.baseId);
    const last = lastRecord(e.name);
    const badge = fmtLastBadge(e.name, last);
    const swapped = active && base && base.name !== e.name;
    const plates = isPlates(e.name);
    const pw = plateKgOf(e.name);
    const lockedOther = !!session && !active;
    const sets = active ? e.sets : makeSets(e.name, e.target, e.warmup);
    if (active && plates) {
      sets.forEach(s => { if (typeof s.p !== 'number') { s.p = kgToPlates(s.w, pw); s.w = +(s.p * pw).toFixed(2); } });
    }
    const rTxt = restTextOf(e, base);
    return `<div id="ex-card-${ei}" class="scroll-mt-40 bg-zinc-900 border border-zinc-800 rounded-2xl p-3">
      <div class="flex justify-between items-start gap-2">
        <div class="min-w-0 flex-1">
          <div class="flex items-start gap-2">
            <h3 class="font-bold text-base leading-tight">${esc(e.name)}</h3>
            <button data-info="${ei}" aria-label="Como fazer" title="Como fazer" class="btn shrink-0 w-7 h-7 -mt-0.5 rounded-full border border-zinc-600 text-zinc-300 text-sm font-bold leading-none">ⓘ</button>
          </div>
          <p class="text-sm text-zinc-300 mt-0.5">${(e.warmup || sets[0]?.warm) ? '<span class="text-amber-400">Aquec. + </span>' : ''}${e.target}x ${esc(e.reps)}${rTxt ? ` <span class="text-zinc-500">• Descanso: ${esc(rTxt)}</span>` : ''}${swapped ? ` <span class="text-amber-400">• substituiu ${esc(base.name)}</span>` : ''}</p>
          <div class="mt-1.5 flex items-center gap-2 flex-wrap">
            <span class="inline-block text-xs font-bold px-2 py-1 rounded-full bg-zinc-800 ${last ? 'text-lime-300' : 'text-zinc-400'}">${badge}</span>
            <div class="inline-flex rounded-lg border border-zinc-700 overflow-hidden text-xs font-bold" role="group" aria-label="Unidade de carga">
              <button ${lockedOther ? 'disabled' : ''} data-unit="kg" data-e="${ei}" class="btn px-2.5 py-1 ${!plates ? 'bg-lime-400 text-black' : 'bg-zinc-950 text-zinc-400'}">kg</button>
              <button ${lockedOther ? 'disabled' : ''} data-unit="plates" data-e="${ei}" class="btn px-2.5 py-1 ${plates ? 'bg-amber-400 text-black' : 'bg-zinc-950 text-zinc-400'}">Placas</button>
            </div>
          </div>
        </div>
        ${active ? `<button data-swap="${ei}" class="btn shrink-0 text-sm font-bold px-3 py-2 rounded-lg border border-amber-400 text-amber-400">Substituir</button>` : ''}
      </div>
      ${plates ? `<div class="mt-2 flex items-center justify-between gap-2 bg-black/50 border border-zinc-800 rounded-xl px-2.5 py-1.5">
        <span class="text-xs text-zinc-400 font-semibold">Peso por placa <span class="text-zinc-500">(p/ volume e PR)</span></span>
        <div class="flex items-center gap-1">
          <button ${lockedOther ? 'disabled' : ''} data-pwstep="-1" data-e="${ei}" class="btn w-7 h-7 rounded-md bg-zinc-800 text-sm font-extrabold">−</button>
          <input ${lockedOther ? 'disabled' : ''} data-pwin="1" data-e="${ei}" type="number" inputmode="decimal" min="0.5" max="250" step="0.5" value="${pw}" class="w-12 h-7 text-center text-xs font-extrabold bg-zinc-950 border border-zinc-700 rounded-md text-amber-300">
          <span class="text-xs text-zinc-400 font-bold">kg</span>
          <button ${lockedOther ? 'disabled' : ''} data-pwstep="1" data-e="${ei}" class="btn w-7 h-7 rounded-md bg-zinc-800 text-sm font-extrabold">+</button>
        </div>
      </div>
      <div class="mt-2 flex items-center text-[11px] font-bold uppercase tracking-wide text-zinc-500 px-2">
        <span class="w-6 text-center">#</span>
        <span class="flex-1 text-center text-amber-400/90">Nº da Placa</span>
        <span class="flex-1 text-center">Repetições</span>
        <span class="w-8 text-center">✓</span>
      </div>` : ''}
      <div class="${plates ? 'mt-1' : 'mt-3'} space-y-2">
        ${sets.map((s, si) => setRow(ei, si, s, active, sets, plates, pw)).join('')}
      </div>
    </div>`;
  }).join('');

  renderCardioCard(cView, active);

  $('sessionBtn').textContent = active ? '■ Finalizar Sessão' : (session ? `Sessão em andamento (Treino ${session.day})` : '▶ Iniciar Sessão');
  $('sessionBtn').className = 'btn w-full py-4 rounded-xl text-lg font-extrabold ' + (active ? 'bg-red-500 text-white' : 'bg-lime-400 text-black');
  $('sessionBtn').disabled = !!session && !active;
  $('cancelBtn').classList.toggle('hidden', !session);
  hud();
}

function renderCardioCard(c, active) {
  const locked = !!session && !active;
  const d = locked ? 'disabled' : '';
  if (!c.enabled) {
    $('cardioBox').innerHTML = `<div class="scroll-mt-40 bg-zinc-900/60 border border-dashed border-zinc-800 rounded-2xl p-3 flex items-center justify-between gap-2">
      <div>
        <p class="text-sm font-bold text-zinc-400">🚴 Cardio da Sessão — Desativado hoje</p>
        <p class="text-xs text-zinc-500">${esc(c.timing)} • ${esc(c.type)} (${esc(c.intensity)})</p>
      </div>
      <button ${d} data-cact="toggle" class="btn shrink-0 text-xs font-bold px-3 py-2 rounded-lg bg-zinc-800 border border-zinc-700 text-sky-300">Ativar</button>
    </div>`;
    return;
  }
  const running = active && c.running;
  const paused = active && !c.running && c.elapsedSec > 0 && !c.done;
  const done = active && c.done;
  const rem = active ? bikeRemSec(c) : c.targetMin * 60;
  const remFmt = String(Math.floor(rem / 60)).padStart(2, '0') + ':' + String(rem % 60).padStart(2, '0');
  const partialMin = active ? Math.max(1, Math.round(bikeElapsedSec(c) / 60)) : c.targetMin;

  let actions = '';
  if (done) {
    actions = `<div class="mt-3 flex items-center justify-between gap-2 bg-emerald-950/60 border border-emerald-500/50 rounded-xl px-3 py-2.5">
      <span class="text-sm font-extrabold text-lime-400">✓ Bike concluída (${c.doneMin} min)</span>
      <button data-cact="reset" class="btn text-xs font-bold px-3 py-1.5 rounded-lg bg-zinc-800 border border-zinc-700 text-zinc-300">Refazer</button>
    </div>`;
  } else if (running) {
    actions = `<div class="mt-3 flex items-center gap-2">
      <div class="flex-1 bg-black border border-sky-400/50 rounded-xl px-3 py-2 flex items-center justify-between">
        <span class="text-xs font-bold uppercase text-sky-300">Pedalando</span>
        <span id="cardioCardTime" class="text-xl font-mono font-extrabold tabular-nums text-sky-400">${remFmt}</span>
      </div>
      <button data-cact="pause" class="btn px-3.5 py-3 rounded-xl bg-zinc-800 border border-zinc-700 font-bold text-sm">⏸ Pausar</button>
      <button data-cact="done" class="btn px-3.5 py-3 rounded-xl bg-sky-400 text-black font-extrabold text-sm">✓ Concluir</button>
    </div>`;
  } else if (paused) {
    actions = `<div class="mt-3 grid grid-cols-2 gap-2">
      <button data-cact="start" class="btn py-3 rounded-xl bg-sky-400 text-black font-extrabold text-sm">▶ Retomar (${remFmt})</button>
      <button data-cact="done" class="btn py-3 rounded-xl bg-zinc-800 border border-zinc-700 font-bold text-sm text-lime-300">✓ Concluir (${partialMin}m)</button>
    </div>`;
  } else {
    actions = `<div class="mt-3 flex items-center gap-2">
      <button ${d} data-cact="start" class="btn flex-1 py-3 rounded-xl bg-sky-400 text-black font-extrabold text-sm">▶ Iniciar Bike (${c.targetMin} min)</button>
      ${active ? `<button data-cact="doneFull" class="btn px-3 py-3 rounded-xl bg-zinc-800 border border-zinc-700 font-bold text-xs text-zinc-200">✓ Já fiz</button>` : ''}
    </div>`;
  }

  $('cardioBox').innerHTML = `<div class="scroll-mt-40 bg-zinc-900 border ${done ? 'border-emerald-500/60' : 'border-sky-500/40'} rounded-2xl p-3">
    <div class="flex items-start justify-between gap-2">
      <div class="min-w-0">
        <div class="flex items-center gap-2 flex-wrap">
          <h3 class="font-bold text-base leading-tight">🚴 Cardio da Sessão</h3>
          <span class="text-xs font-bold px-2 py-0.5 rounded-full bg-sky-950 text-sky-300 border border-sky-500/30">${esc(c.timing)}</span>
        </div>
        <p class="text-sm text-zinc-300 mt-0.5">${esc(c.type)} <span class="text-zinc-500">• ${esc(c.intensity)}</span></p>
      </div>
      <button ${d} data-cact="toggle" class="btn shrink-0 text-xs font-bold px-2.5 py-1.5 rounded-lg bg-zinc-800 border border-zinc-700 text-zinc-300">Sem bike hoje</button>
    </div>
    <div class="mt-2.5 flex items-center justify-between gap-2 bg-black/60 border border-zinc-800 rounded-xl px-2.5 py-1.5">
      <span class="text-xs font-bold uppercase text-zinc-400">Meta de hoje</span>
      <div class="flex items-center gap-1.5">
        <button ${d} data-cact="step" data-dir="-5" class="btn w-9 h-9 rounded-lg bg-zinc-800 text-base font-extrabold">−5</button>
        <input ${d} id="cardioMinInput" type="number" inputmode="numeric" min="1" max="180" value="${c.targetMin}" class="w-14 h-9 text-center text-base font-extrabold bg-zinc-950 border border-zinc-700 rounded-lg">
        <span class="text-xs text-zinc-400 font-bold">min</span>
        <button ${d} data-cact="step" data-dir="5" class="btn w-9 h-9 rounded-lg bg-zinc-800 text-base font-extrabold">+5</button>
      </div>
    </div>
    ${actions}
  </div>`;
}

function setRow(ei, si, s, active, sets, plates = false, pw = DEFAULT_PLATE_KG) {
  const label = s.warm ? 'Aq' : sets.slice(0, si).filter(x => !x.warm).length + 1;
  const d = active ? '' : 'disabled';
  const stepBtn = (kind, dir, lbl) => `<button ${d} data-step="${kind}" data-dir="${dir}" data-e="${ei}" data-s="${si}" class="btn w-11 h-12 rounded-lg bg-zinc-800 text-2xl font-bold">${lbl}</button>`;
  const inp = (kind, val, step, mode = 'decimal', extraCls = '') => `<input ${d} data-in="${kind}" data-e="${ei}" data-s="${si}" type="number" inputmode="${mode}" min="0" step="${step}" value="${val || ''}" placeholder="0" class="w-full min-w-0 h-12 text-center text-lg font-bold bg-black border border-zinc-700 rounded-lg ${extraCls}">`;
  const pVal = plates ? (typeof s.p === 'number' ? s.p : kgToPlates(s.w, pw)) : 0;
  const loadCtrl = plates
    ? `${stepBtn('w', -1, '−')}${inp('w', pVal, 1, 'numeric', 'text-amber-300 border-amber-500/40')}${stepBtn('w', 1, '+')}<span class="text-xs font-bold text-amber-400" title="Placa ${pVal || 0}">pl</span>`
    : `${stepBtn('w', -1, '−')}${inp('w', s.w, 0.5)}${stepBtn('w', 1, '+')}<span class="text-xs text-zinc-500">kg</span>`;
  return `<div class="flex items-center gap-1.5 p-1.5 rounded-xl border ${s.warm ? 'border-dashed border-amber-500/60' : 'border-zinc-800'} ${s.done ? 'set-done' : ''}">
    <span class="w-6 text-center text-sm font-extrabold ${s.warm ? 'text-amber-400' : 'text-zinc-400'}" ${s.warm ? 'title="Aquecimento (não conta no volume/PR)"' : ''}>${label}</span>
    <div class="flex items-center flex-1 gap-1 min-w-0">${loadCtrl}</div>
    <div class="flex items-center flex-1 gap-1 min-w-0">${stepBtn('r', -1, '−')}${inp('r', s.r, 1, 'numeric')}${stepBtn('r', 1, '+')}</div>
    <input ${d} data-done="1" data-e="${ei}" data-s="${si}" type="checkbox" ${s.done ? 'checked' : ''} class="w-8 h-8 accent-lime-400 shrink-0">
  </div>`;
}

// seletor do plano semanal (3 dias base / 4 dias com Treino D) — bloqueado durante a sessão
$('modeSeg').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || session) return;
  const m = +b.dataset.mode; if (m === planDays()) return;
  state.settings.daysPerWeek = m; state.settings.daysPerWeekAt = Date.now(); save(false);
  if (!dayActive(currentDay)) currentDay = 'A';
  renderTreino();
});

// eventos do card de cardio (Bike ergométrica)
$('cardioBox').addEventListener('click', e => {
  const b = e.target.closest('button[data-cact]'); if (!b) return;
  const act = b.dataset.cact;
  if (act === 'toggle') return toggleCardioEnabled(currentDay);
  if (act === 'step') {
    const cur = (session && session.day === currentDay ? ensureSessionCardio().targetMin : getCardioDraft(currentDay).targetMin);
    return setCardioMinutes(currentDay, cur + (+b.dataset.dir));
  }
  if (act === 'start') return startBike();
  if (act === 'pause') return pauseBike();
  if (act === 'done') return completeBike();
  if (act === 'doneFull') return completeBike(ensureSessionCardio()?.targetMin);
  if (act === 'reset') return resetBike();
});
$('cardioBox').addEventListener('change', e => {
  if (e.target.id === 'cardioMinInput') setCardioMinutes(currentDay, parseInt(e.target.value, 10) || 1);
});

// delegação de eventos
$('exercises').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.info !== undefined) return openInfo(+b.dataset.info);
  if (b.dataset.unit !== undefined) {
    const it = viewList[+b.dataset.e]; if (it) setUnitMode(it.name, b.dataset.unit);
    return;
  }
  if (b.dataset.pwstep !== undefined) {
    const it = viewList[+b.dataset.e];
    if (it) setPlateWeight(it.name, plateKgOf(it.name) + (+b.dataset.pwstep));
    return;
  }
  if (!session) return;
  if (b.dataset.swap !== undefined) return openSwap(+b.dataset.swap);
  if (b.dataset.step) {
    session.lastIdx = +b.dataset.e;
    const ex = session.exercises[+b.dataset.e];
    const s = ex.sets[+b.dataset.s];
    const k = b.dataset.step, dir = +b.dataset.dir;
    if (k === 'w' && isPlates(ex.name)) {
      const pw = plateKgOf(ex.name);
      const curP = typeof s.p === 'number' ? s.p : kgToPlates(s.w, pw);
      s.p = Math.max(0, Math.round(curP + dir));
      s.w = +(s.p * pw).toFixed(2);
    } else {
      s[k] = Math.max(0, +((s[k] || 0) + dir * (k === 'w' ? 2.5 : 1)).toFixed(2));
    }
    saveSession(); renderTreino();
  }
});
$('exercises').addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.pwin) {
    const it = viewList[+t.dataset.e];
    if (it) setPlateWeight(it.name, t.value);
    return;
  }
  if (!session) return;
  const ex = session.exercises[+t.dataset.e];
  const s = ex?.sets[+t.dataset.s]; if (!s) return;
  if (t.dataset.in) {
    const val = Math.max(0, parseFloat(String(t.value).replace(',', '.')) || 0);
    if (t.dataset.in === 'w' && isPlates(ex.name)) {
      s.p = Math.round(val);
      s.w = +(s.p * plateKgOf(ex.name)).toFixed(2);
    } else {
      s[t.dataset.in] = val;
    }
  }
  session.lastIdx = +t.dataset.e;
  if (t.dataset.done) {
    s.done = t.checked;
    if (s.done) { // inicia o descanso, exceto se foi a última série da sessão
      const allDone = session.exercises.every(x => x.sets.every(y => y.warm || y.done));
      if (allDone) stopRest();
      else {
        const ex = session.exercises[+t.dataset.e];
        startRest(s.warm ? WARMUP_REST : restOf(ex, state.routine[session.day]?.exercises.find(x => x.id === ex.baseId)));
      }
    }
  }
  saveSession(); renderTreino();
});

/* ---------- Como fazer (tutorial + ilustração) ---------- */
let viewList = [];
function openInfo(ei) {
  const it = viewList[ei]; if (!it) return;
  const base = state.routine[currentDay]?.exercises.find(x => x.id === it.baseId);
  const info = resolveExerciseInfo(it.name, base);
  const block = (icon, label, color, text) => `<div class="bg-zinc-900 border border-zinc-800 rounded-xl p-3">
    <p class="text-xs font-extrabold uppercase tracking-wide ${color} mb-1">${icon} ${label}</p>
    <p class="text-sm text-zinc-200 leading-relaxed">${esc(text)}</p></div>`;
  openModal(`<div class="flex items-start justify-between gap-2 mb-3">
      <h3 class="text-lg font-extrabold leading-tight">${esc(info.title)}</h3>
      <button class="btn shrink-0 w-9 h-9 rounded-full bg-zinc-800 font-bold" onclick="closeModal()" aria-label="Fechar">✕</button></div>
    ${info.svg}
    ${info.note ? `<p class="text-xs text-amber-300 mt-2">${esc(info.note)}</p>` : ''}
    <div class="mt-3 space-y-2">
      ${block('🧍', 'Posição inicial', 'text-lime-400', info.pos)}
      ${block('🔁', 'Execução', 'text-sky-400', info.exec)}
      ${block('⚠️', 'Dica de falha / segurança', 'text-amber-400', info.tip)}
      ${(it.warmup || base?.warmup) ? block('🔥', 'Aquecimento', 'text-orange-400', '1 série leve antes das séries válidas: ~50% da carga de trabalho, 8–10 repetições, longe da falha. Não conta para volume, histórico nem recordes.') : ''}
    </div>
    <button class="btn w-full mt-3 py-3 rounded-xl bg-lime-400 text-black font-extrabold" onclick="closeModal()">Entendi</button>`);
}

$('sessionBtn').onclick = () => session ? confirmFinish() : startSession();
$('cancelBtn').onclick = () => {
  openModal(`<h3 class="text-xl font-bold mb-2">Cancelar sessão?</h3><p class="text-zinc-400 mb-4">Os dados desta sessão serão descartados.</p>
  <div class="grid grid-cols-2 gap-2"><button class="btn py-3 rounded-xl bg-zinc-800 font-bold" onclick="closeModal()">Voltar</button>
  <button class="btn py-3 rounded-xl bg-red-500 font-bold" id="yesCancel">Descartar</button></div>`);
  $('yesCancel').onclick = () => { const d = session?.day; session = null; if (d) delete cardioDraft[d]; saveSession(); stopRest(); releaseWake(); closeModal(); renderTreino(); renderBike(); tick(); };
};

function startSession() {
  session = {
    day: currentDay, title: dayTitle(currentDay), plan: planDays(), start: Date.now(),
    cardio: makeSessionCardio(currentDay),
    exercises: dayExercises(currentDay).map(e => ({ baseId: e.id, name: e.name, target: e.sets, reps: e.reps, restSeconds: e.restSeconds, restLabel: e.restLabel, warmup: !!e.warmup, sets: makeSets(e.name, e.sets, e.warmup) }))
  };
  wakeWanted = true; requestWake();
  saveSession(); renderTreino(); tick();
  notifyUser('Treino ' + session.day + ' iniciado', 'Primeiro exercício: ' + session.exercises[0].name, 'gs-start');
}

/* ---------- Substituição ---------- */
function openSwap(ei) {
  const e = session.exercises[ei];
  const base = state.routine[session.day].exercises.find(x => x.id === e.baseId);
  const opts = base ? [base.name, ...base.alternatives].filter(n => n !== e.name) : [];
  openModal(`<h3 class="text-xl font-bold mb-1">Substituir exercício</h3>
    <p class="text-sm text-zinc-400 mb-3">Atual: ${esc(e.name)} (vale só para esta sessão)</p>
    <div class="space-y-2 mb-3">${opts.map((o, i) => {
    const l = lastRecord(o);
    const lTxt = l ? (isPlates(o)
      ? `Placa ${(typeof l.p === 'number' && l.p > 0 ? l.p : kgToPlates(l.w, plateKgOf(o)))} x ${l.r}`
      : `${fmtNum(l.w)}kg x ${l.r}`) : '';
    return `<label class="flex items-center gap-3 p-3 rounded-xl border border-zinc-700 bg-zinc-900">
        <input type="radio" name="alt" value="${esc(o)}" ${i === 0 ? 'checked' : ''} class="accent-lime-400 w-5 h-5">
        <span class="flex-1 font-semibold">${esc(o)}</span>
        <span class="text-xs text-zinc-400">${lTxt}</span></label>`;
  }).join('')}
      <label class="flex items-center gap-3 p-3 rounded-xl border border-zinc-700 bg-zinc-900">
        <input type="radio" name="alt" value="__custom" class="accent-lime-400 w-5 h-5">
        <input id="customEx" placeholder="Digitar outro exercício" class="flex-1 min-w-0 bg-black border border-zinc-700 rounded-lg p-2" oninput="document.querySelector('input[value=__custom]').checked=true"></label>
    </div>
    <div class="grid grid-cols-2 gap-2"><button class="btn py-3 rounded-xl bg-zinc-800 font-bold" onclick="closeModal()">Cancelar</button>
    <button id="confirmSwap" class="btn py-3 rounded-xl bg-lime-400 text-black font-extrabold">Confirmar</button></div>`);
  $('confirmSwap').onclick = () => {
    let v = document.querySelector('input[name=alt]:checked')?.value;
    if (v === '__custom') v = $('customEx').value.trim();
    if (!v) return;
    e.name = v;
    e.sets = makeSets(v, e.target, e.warmup); // puxa histórico do substituto
    saveSession(); closeModal(); renderTreino();
  };
}

/* ---------- Finalizar ---------- */
function confirmFinish() {
  const pending = session.exercises.reduce((n, e) => n + validSets(e).filter(s => !s.done).length, 0);
  const c = ensureSessionCardio();
  const bikeUntouched = c && c.enabled && !c.done && bikeElapsedSec(c) < 30;
  if (!pending && !bikeUntouched) return finishSession();
  if (pending) {
    openModal(`<h3 class="text-xl font-bold mb-2">Finalizar sessão?</h3>
      <p class="text-zinc-400 mb-4">${pending} série(s) não concluída(s) — elas não contarão no volume nem serão salvas.${bikeUntouched ? ` A bike (${c.targetMin} min) também não foi iniciada.` : ''}</p>
      <div class="space-y-2">
        ${bikeUntouched ? `<button id="yesFinishWithBike" class="btn w-full py-3 rounded-xl bg-sky-400 text-black font-extrabold">Finalizar + contar ${c.targetMin} min de Bike</button>` : ''}
        <div class="grid grid-cols-2 gap-2">
          <button class="btn py-3 rounded-xl bg-zinc-800 font-bold" onclick="closeModal()">Voltar</button>
          <button id="yesFinish" class="btn py-3 rounded-xl bg-red-500 font-bold">Finalizar${bikeUntouched ? ' sem Bike' : ''}</button>
        </div>
      </div>`);
    $('yesFinish').onclick = () => finishSession(bikeUntouched ? 0 : undefined);
    if ($('yesFinishWithBike')) $('yesFinishWithBike').onclick = () => finishSession(c.targetMin);
    return;
  }
  // Todas as séries feitas, apenas a bike prescrita não foi iniciada no timer
  openModal(`<h3 class="text-xl font-bold mb-2">🚴 E a Bike de hoje?</h3>
    <p class="text-zinc-400 mb-4">Prescrição: <b class="text-white">${c.targetMin} min de ${esc(c.type)}</b> (${esc(c.intensity)}). Deseja registrar no relatório?</p>
    <div class="space-y-2">
      <button id="yesBikeDone" class="btn w-full py-3.5 rounded-xl bg-lime-400 text-black font-extrabold">✓ Fiz os ${c.targetMin} min — Finalizar</button>
      <div class="grid grid-cols-2 gap-2">
        <button class="btn py-3 rounded-xl bg-zinc-800 font-bold" onclick="closeModal()">Voltar / Iniciar timer</button>
        <button id="noBikeDone" class="btn py-3 rounded-xl bg-zinc-900 border border-zinc-700 text-zinc-300 font-bold">Pulei a Bike hoje</button>
      </div>
    </div>`);
  $('yesBikeDone').onclick = () => finishSession(c.targetMin);
  $('noBikeDone').onclick = () => finishSession(0);
}

function finishSession(cardioOverrideMin) {
  const end = Date.now();
  const c = ensureSessionCardio();
  const timerSec = bikeElapsedSec(c);
  let cardioMin = 0;
  if (typeof cardioOverrideMin === 'number') cardioMin = Math.max(0, Math.round(cardioOverrideMin));
  else if (c && c.enabled) {
    if (c.done) cardioMin = c.doneMin || c.targetMin;
    else if (timerSec >= 30) cardioMin = Math.max(1, Math.round(timerSec / 60));
  }
  const totalSets = session.exercises.reduce((n, e) => n + validSets(e).length, 0);
  const exercises = session.exercises
    .map(e => {
      const pl = isPlates(e.name), pw = plateKgOf(e.name);
      return {
        name: e.name,
        sets: e.sets.filter(s => s.done && !s.warm).map(s => {
          if (pl) {
            const p = Math.max(0, Math.round(typeof s.p === 'number' ? s.p : kgToPlates(s.w, pw)));
            return { w: +(p * pw).toFixed(2), r: s.r, ...(p > 0 ? { p } : {}) };
          }
          return { w: s.w, r: s.r };
        })
      };
    })
    .filter(e => e.sets.length);
  const volume = exercises.reduce((v, e) => v + e.sets.reduce((a, s) => a + s.w * s.r, 0), 0);
  const duration = end - session.start;
  const entry = {
    id: uid(), day: session.day, title: session.title || dayTitle(session.day), plan: session.plan || planDays(),
    start: session.start, end, duration, volume, exercises,
    ...(cardioMin > 0 && c ? { cardio: { type: c.type, minutes: cardioMin, timerMs: Math.min(duration, timerSec * 1000), intensity: c.intensity } } : {})
  };
  const prevHistory = state.history.slice(); // histórico ANTES desta sessão (base de PRs e comparativo)
  const finishedDay = session.day;
  if (exercises.length || cardioMin > 0) { state.history.push(entry); histAsc(); save(); }
  session = null; delete cardioDraft[finishedDay]; bikeFlashUntil = 0;
  saveSession(); stopRest(); releaseWake();
  renderTreino(); renderBike(); tick();

  if (!exercises.length && !cardioMin) {
    return openModal(`<h3 class="text-xl font-bold mb-2">Sessão encerrada</h3>
      <p class="text-zinc-400 mb-4">Nenhuma série nem cardio concluídos; nada foi salvo.</p>
      <button class="btn w-full py-3 rounded-xl bg-lime-400 text-black font-extrabold" onclick="closeModal()">Fechar</button>`);
  }
  renderReportModal(buildReport(entry, prevHistory, totalSets));
  if (state.settings.token) {
    $('finishSync').textContent = '☁️ Sincronizando...';
    sync().then(m => { const el = $('finishSync'); if (el) el.textContent = m; });
  } else $('finishSync').textContent = 'Sync desativado (configure o token em Ajustes).';
}

/* ================= TIMER + HUD ================= */
const pad2 = n => String(n).padStart(2, '0');
const fmtShort = ms => { // MM:SS (H:MM:SS após 1h)
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600);
  return (h ? h + ':' : '') + pad2(Math.floor(s / 60) % 60) + ':' + pad2(s % 60);
};
function tick() {
  $('timer').textContent = session ? fmtDur(Date.now() - session.start) : '00:00:00';
  $('timer').classList.toggle('text-lime-400', !!session);
  hud();
}
setInterval(tick, 1000);

/** Exercício atual: 1º com séries pendentes; se tudo feito, o último em que houve interação. */
function currentExIdx() {
  const i = session.exercises.findIndex(e => e.sets.some(s => !s.warm && !s.done));
  if (i >= 0) return i;
  return Math.min(session.lastIdx ?? session.exercises.length - 1, session.exercises.length - 1);
}
function hud() {
  const on = !!session;
  $('hud').classList.toggle('hidden', !on);
  $('timer').classList.toggle('hidden', on); // o cronômetro passa a viver no HUD
  if (!on) return;
  $('hudTime').textContent = fmtShort(Date.now() - session.start);
  const c = ensureSessionCardio();
  const pendingIdx = session.exercises.findIndex(e => e.sets.some(s => !s.warm && !s.done));
  if (pendingIdx < 0 && c && c.enabled) {
    $('hudExName').textContent = '🚴 ' + c.type;
    $('hudExSets').textContent = c.done ? `${c.doneMin} min concluídos ✓` : `${c.timing} · ${c.targetMin} min (${c.intensity})`;
    $('hudEx').dataset.target = 'cardio';
  } else {
    const i = currentExIdx(), e = session.exercises[i];
    const done = validSets(e).filter(s => s.done).length;
    $('hudExName').textContent = e.name;
    $('hudExSets').textContent = `Exercício ${i + 1}/${session.exercises.length} · ${done}/${validSets(e).length} séries`;
    $('hudEx').dataset.target = 'ex';
  }
  const ccTime = $('cardioCardTime');
  if (ccTime && c && c.running) {
    const rem = bikeRemSec(c);
    ccTime.textContent = String(Math.floor(rem / 60)).padStart(2, '0') + ':' + String(rem % 60).padStart(2, '0');
  }
  updateWakeUI();
}
$('hudEx').onclick = () => {
  if (!session) return;
  showTab('treino');
  const card = $('hudEx').dataset.target === 'cardio' ? $('cardioBox') : $('ex-card-' + currentExIdx());
  if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
};

/* ================= WAKE LOCK ================= */
const wakeSupported = 'wakeLock' in navigator;
let wakeLock = null, wakeWanted = true;
async function requestWake() {
  if (session && wakeWanted && wakeSupported && !wakeLock && document.visibilityState === 'visible') {
    try {
      const l = await navigator.wakeLock.request('screen');
      wakeLock = l; l.addEventListener('release', () => { if (wakeLock === l) wakeLock = null; updateWakeUI(); });
    } catch (e) { wakeLock = null; } // sem suporte/permissão/bateria baixa: falha silenciosa
  }
  updateWakeUI();
}
function releaseWake() {
  const l = wakeLock; wakeLock = null;
  if (l) l.release().catch(() => { });
  updateWakeUI();
}
function updateWakeUI() {
  const b = $('hudWake'); if (!b) return;
  const active = !!wakeLock;
  b.textContent = active ? '☀️' : '🌙';
  b.title = !wakeSupported ? 'Manter tela ligada: não suportado neste navegador'
    : (active ? 'Tela ligada (toque para desligar)' : 'Tela pode apagar (toque para manter ligada)');
  b.setAttribute('aria-pressed', String(active));
  b.classList.toggle('border-lime-400', active); b.classList.toggle('border-zinc-600', !active);
  b.classList.toggle('opacity-40', !wakeSupported);
}
$('hudWake').onclick = () => {
  if (!wakeSupported || !session) return;
  wakeWanted = !wakeWanted;
  wakeWanted ? requestWake() : releaseWake();
};
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (session) requestWake(); // o sistema libera o lock ao sair do app; reativa ao voltar
  renderRest(); renderBike(); tick();
});

/* ================= NOTIFICAÇÕES ================= */
function notifyUser(title, body, tag) {
  if (!state.settings.notify || !('Notification' in window) || Notification.permission !== 'granted') return;
  const opts = { body, tag, silent: true, icon: 'icon-192.png', badge: 'icon-192.png' };
  const fallback = () => { try { new Notification(title, opts); } catch (e) { } };
  if ('serviceWorker' in navigator) navigator.serviceWorker.getRegistration().then(r => r ? r.showNotification(title, opts) : fallback()).catch(fallback);
  else fallback();
}

/* ================= MODAL ================= */
function openModal(html) { $('modalBox').innerHTML = html; $('modal').classList.remove('hidden'); $('modal').classList.add('flex'); }
function closeModal() { $('modal').classList.add('hidden'); $('modal').classList.remove('flex'); }
$('modal').addEventListener('click', e => { if (e.target === $('modal')) closeModal(); });

/* ================= PROGRESSO ================= */
let chart;
function renderProgress() {
  const names = [...new Set(state.history.flatMap(h => h.exercises.map(e => e.name)))].sort((a, b) => a.localeCompare(b));
  const prevSel = $('exSelect').value;
  $('exSelect').innerHTML = names.map(n => `<option>${esc(n)}</option>`).join('');
  if (names.includes(prevSel)) $('exSelect').value = prevSel;
  $('progEmpty').classList.toggle('hidden', names.length > 0);
  $('progBody').classList.toggle('hidden', !names.length);
  $('exSelect').classList.toggle('hidden', !names.length);
  if (!names.length) return;

  const name = $('exSelect').value;
  const pts = sortedHistory().map(h => {
    const e = h.exercises.find(x => x.name === name); if (!e) return null;
    return {
      date: new Date(h.start).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }),
      max: Math.max(...e.sets.map(s => s.w)), vol: e.sets.reduce((a, s) => a + s.w * s.r, 0)
    };
  }).filter(Boolean);
  $('prLoad').textContent = fmtNum(Math.max(...pts.map(p => p.max))) + ' kg';
  $('prVol').textContent = fmtNum(Math.max(...pts.map(p => p.vol))) + ' kg';

  if (typeof Chart === 'undefined') return;
  if (chart) chart.destroy();
  const grid = { color: '#27272a' }, tick = { color: '#d4d4d8' };
  chart = new Chart($('chart'), {
    type: 'line',
    data: {
      labels: pts.map(p => p.date), datasets: [
        { label: 'Carga máx (kg)', data: pts.map(p => p.max), borderColor: '#a3e635', backgroundColor: '#a3e635', yAxisID: 'y', tension: .25, pointRadius: 4 },
        { label: 'Volume (kg)', data: pts.map(p => p.vol), borderColor: '#fbbf24', backgroundColor: '#fbbf24', yAxisID: 'y1', tension: .25, pointRadius: 4 }]
    },
    options: {
      responsive: true, interaction: { mode: 'index', intersect: false },
      plugins: { legend: { labels: { color: '#fff' } } },
      scales: {
        x: { ticks: tick, grid },
        y: { position: 'left', ticks: tick, grid, title: { display: true, text: 'Carga', color: '#a3e635' } },
        y1: { position: 'right', ticks: tick, grid: { drawOnChartArea: false }, title: { display: true, text: 'Volume', color: '#fbbf24' } }
      }
    }
  });
}
$('exSelect').onchange = renderProgress;

/* ================= SYNC (GitHub Gist) ================= */
function setStatus(t) { $('syncStatus').textContent = t; }
function mergeData(remote) {
  const ids = new Set(state.history.map(h => h.id));
  (remote.history || []).forEach(h => { if (!ids.has(h.id)) state.history.push(h); });
  histAsc();
  // peso corporal: vence o valor mais recente (bodyWeightAt)
  if ((remote.bodyWeightAt || 0) > (state.settings.bodyWeightAt || 0)) {
    if (remote.bodyWeight > 0) state.settings.bodyWeight = remote.bodyWeight; else delete state.settings.bodyWeight;
    state.settings.bodyWeightAt = remote.bodyWeightAt;
  }
  // plano 3/4 dias: vence o valor mais recente (daysPerWeekAt)
  if ((remote.daysPerWeekAt || 0) > (state.settings.daysPerWeekAt || 0) && (remote.daysPerWeek === 3 || remote.daysPerWeek === 4)) {
    state.settings.daysPerWeek = remote.daysPerWeek; state.settings.daysPerWeekAt = remote.daysPerWeekAt;
  }
  // preferências de unidade por exercício (kg vs Placas + peso/placa): vence o mais recente por exercício
  if (remote.exerciseUnits && typeof remote.exerciseUnits === 'object') {
    state.exerciseUnits = state.exerciseUnits || {};
    Object.entries(remote.exerciseUnits).forEach(([k, v]) => {
      if (!v || typeof v !== 'object') return;
      const cur = state.exerciseUnits[k];
      if (!cur || (v.updatedAt || 0) > (cur.updatedAt || 0)) {
        state.exerciseUnits[k] = {
          unitMode: v.unitMode === 'plates' ? 'plates' : 'kg',
          plateWeightKg: v.plateWeightKg > 0 ? v.plateWeightKg : DEFAULT_PLATE_KG,
          updatedAt: v.updatedAt || 0
        };
      }
    });
  }
  // só adota a rotina remota se for tão nova quanto a ficha local (evita reverter a ficha atualizada)
  if ((remote.routineVersion || 1) >= (state.routineVersion || 1) && (remote.updatedAt || 0) > (state.updatedAt || 0) && remote.routine) {
    state.routine = remote.routine; state.routineVersion = remote.routineVersion || 1;
  }
}
async function gh(path, opts = {}) {
  const r = await fetch('https://api.github.com' + path, {
    ...opts, headers: {
      Authorization: 'Bearer ' + state.settings.token, Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json', ...(opts.headers || {})
    }
  });
  if (!r.ok) throw new Error(r.status === 401 ? 'Token inválido (401)' : r.status === 404 ? 'Gist não encontrado (404)' : 'Erro ' + r.status);
  return r.json();
}
let syncing = false;
async function sync() {
  const { token } = state.settings;
  if (!token) return 'Informe o token em Ajustes.';
  if (!navigator.onLine) { setStatus('Offline — sync pendente'); return 'Sem conexão. Dados salvos localmente.'; }
  if (syncing) return 'Sync em andamento...';
  syncing = true; setStatus('Sincronizando...');
  try {
    if (state.settings.gistId) {
      const g = await gh('/gists/' + state.settings.gistId);
      const f = g.files[GIST_FILE];
      if (f) {
        const content = f.truncated ? await (await fetch(f.raw_url)).text() : f.content;
        mergeData(JSON.parse(content));
      }
    }
    save(false);
    const body = { history: state.history, routine: state.routine, routineVersion: state.routineVersion, updatedAt: state.updatedAt, bodyWeight: state.settings.bodyWeight || null, bodyWeightAt: state.settings.bodyWeightAt || 0, daysPerWeek: state.settings.daysPerWeek || null, daysPerWeekAt: state.settings.daysPerWeekAt || 0, exerciseUnits: state.exerciseUnits || {} };
    const files = { [GIST_FILE]: { content: JSON.stringify(body) } };
    if (state.settings.gistId) await gh('/gists/' + state.settings.gistId, { method: 'PATCH', body: JSON.stringify({ files }) });
    else {
      const g = await gh('/gists', { method: 'POST', body: JSON.stringify({ description: 'GymSync data', public: false, files }) });
      state.settings.gistId = g.id; save(false); $('gistId').value = g.id;
    }
    const t = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    setStatus('Sincronizado ' + t); if ($('bodyWeight')) $('bodyWeight').value = state.settings.bodyWeight || '';
    renderTreino(); if (currentTab === 'progresso') renderProgress();
    return '✅ Sincronizado às ' + t;
  } catch (e) {
    setStatus('Erro de sync');
    return '❌ ' + e.message;
  } finally { syncing = false; }
}

function fillSettingsForm() {
  $('token').value = state.settings.token || ''; $('gistId').value = state.settings.gistId || '';
  $('bodyWeight').value = state.settings.bodyWeight || '';
  $('notifyToggle').checked = !!state.settings.notify && 'Notification' in window && Notification.permission === 'granted';
}
function readSettingsForm() {
  state.settings.token = $('token').value.trim();
  state.settings.gistId = $('gistId').value.trim();
  const raw = $('bodyWeight').value.trim(), bw = parseFloat(raw.replace(',', '.'));
  if (bw > 0 && bw < 500) {
    if (bw !== state.settings.bodyWeight) { state.settings.bodyWeight = bw; state.settings.bodyWeightAt = Date.now(); }
  } else if (!raw && state.settings.bodyWeight) { delete state.settings.bodyWeight; state.settings.bodyWeightAt = Date.now(); } // volta ao padrão (75 kg)
  save(false);
}
$('saveSettings').onclick = () => { readSettingsForm(); $('syncMsg').textContent = 'Ajustes salvos.'; };
$('syncNow').onclick = async () => {
  readSettingsForm();
  $('syncMsg').textContent = 'Sincronizando...';
  $('syncMsg').textContent = await sync();
};
$('notifyToggle').onchange = async () => {
  const cb = $('notifyToggle'), msg = $('notifyMsg');
  if (!cb.checked) { state.settings.notify = false; save(false); msg.textContent = 'Notificações desativadas.'; return; }
  if (!('Notification' in window)) {
    cb.checked = false; state.settings.notify = false; save(false);
    msg.textContent = 'Notificações não suportadas aqui. No iPhone, instale o app na Tela de Início (iOS 16.4+).'; return;
  }
  let perm = Notification.permission;
  if (perm === 'default') { try { perm = await Notification.requestPermission(); } catch (e) { perm = 'denied'; } }
  state.settings.notify = perm === 'granted'; cb.checked = state.settings.notify; save(false);
  msg.textContent = state.settings.notify ? 'Notificações ativadas.' : 'Permissão negada. Libere nas configurações do navegador/sistema.';
};
$('exportBtn').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' }));
  a.download = 'gymsync-backup.json'; a.click();
};
window.addEventListener('online', () => setStatus('Online'));
window.addEventListener('offline', () => setStatus('Offline'));

/* ================= INIT ================= */
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
setStatus(navigator.onLine ? 'Online' : 'Offline');
renderTreino(); renderBike(); tick(); showTab('treino');
if (session) requestWake();
if (state.settings.token && state.settings.gistId && !session) sync(); // puxa dados ao abrir
