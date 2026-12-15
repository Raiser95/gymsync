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
  return { routine: defaultRoutine(), routineVersion: ROUTINE_VERSION, history: [], settings: { token: '', gistId: '' }, updatedAt: 0 };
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

/** Última sessão que contém o exercício -> melhor série (maior carga). */
function lastRecord(name) {
  for (let i = state.history.length - 1; i >= 0; i--) {
    const h = state.history[i];
    const e = h.exercises.find(x => x.name === name);
    if (e) {
      const done = e.sets.filter(s => s.w > 0 || s.r > 0);
      if (!done.length) continue;
      const best = done.reduce((a, b) => (b.w > a.w || (b.w === a.w && b.r > a.r)) ? b : a);
      return { w: best.w, r: best.r, sets: done };
    }
  }
  return null;
}
const sortedHistory = () => [...state.history].sort((a, b) => a.start - b.start);
function histAsc() { state.history.sort((a, b) => a.start - b.start); }

// warmup=true: insere 1 série leve (warm) no início: ~50% da melhor carga anterior, 10 reps.
// Séries de aquecimento nunca vão para o histórico, volume ou PRs.
function makeSets(name, count, warmup) {
  const last = lastRecord(name);
  const sets = Array.from({ length: count }, (_, i) => {
    const ls = last && (last.sets[i] || last.sets[last.sets.length - 1]);
    return { w: ls ? ls.w : 0, r: ls ? ls.r : 0, done: false };
  });
  if (warmup) sets.unshift({ w: last ? Math.round(last.w * 0.5 / 2.5) * 2.5 : 0, r: 10, done: false, warm: true });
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
  $('dayTitle').textContent = `Treino ${currentDay} — ${active && session.title ? session.title : dayTitle(currentDay)}`;
  $('dayMeta').textContent = `≈ ${estimateMinutes(exs)} min · ${exs.length} exercícios · ${exs.reduce((n, e) => n + e.sets, 0)} séries válidas · ${exs.filter(e => e.warmup).length} aquecimentos`;
  const list = active ? session.exercises : exs.map(e => ({ baseId: e.id, name: e.name, sets: null, target: e.sets, reps: e.reps, restSeconds: e.restSeconds, warmup: !!e.warmup }));
  viewList = list;
  if (!session) stopRest();

  $('exercises').innerHTML = list.map((e, ei) => {
    const base = day.exercises.find(x => x.id === e.baseId);
    const last = lastRecord(e.name);
    const badge = last ? `Último: ${fmtNum(last.w)}kg x ${last.r} reps` : 'Sem registro';
    const swapped = active && base && base.name !== e.name;
    const sets = active ? e.sets : makeSets(e.name, e.target, e.warmup);
    return `<div id="ex-card-${ei}" class="scroll-mt-40 bg-zinc-900 border border-zinc-800 rounded-2xl p-3">
      <div class="flex justify-between items-start gap-2">
        <div class="min-w-0">
          <div class="flex items-start gap-2">
            <h3 class="font-bold text-base leading-tight">${esc(e.name)}</h3>
            <button data-info="${ei}" aria-label="Como fazer" title="Como fazer" class="btn shrink-0 w-7 h-7 -mt-0.5 rounded-full border border-zinc-600 text-zinc-300 text-sm font-bold leading-none">ⓘ</button>
          </div>
          <p class="text-sm text-zinc-300 mt-0.5">${(e.warmup || sets[0]?.warm) ? '<span class="text-amber-400">Aquec. + </span>' : ''}${e.target}x ${esc(e.reps)}${restOf(e, base) ? ` <span class="text-zinc-500">• Descanso: ${fmtRest(restOf(e, base))}</span>` : ''}${swapped ? ` <span class="text-amber-400">• substituiu ${esc(base.name)}</span>` : ''}</p>
          <span class="inline-block mt-1 text-xs font-bold px-2 py-1 rounded-full bg-zinc-800 ${last ? 'text-lime-300' : 'text-zinc-400'}">${badge}</span>
        </div>
        ${active ? `<button data-swap="${ei}" class="btn shrink-0 text-sm font-bold px-3 py-2 rounded-lg border border-amber-400 text-amber-400">Substituir</button>` : ''}
      </div>
      <div class="mt-3 space-y-2">
        ${sets.map((s, si) => setRow(ei, si, s, active, sets)).join('')}
      </div>
    </div>`;
  }).join('');

  $('sessionBtn').textContent = active ? '■ Finalizar Sessão' : (session ? `Sessão em andamento (Treino ${session.day})` : '▶ Iniciar Sessão');
  $('sessionBtn').className = 'btn w-full py-4 rounded-xl text-lg font-extrabold ' + (active ? 'bg-red-500 text-white' : 'bg-lime-400 text-black');
  $('sessionBtn').disabled = !!session && !active;
  $('cancelBtn').classList.toggle('hidden', !session);
  hud();
}

function setRow(ei, si, s, active, sets) {
  const label = s.warm ? 'Aq' : sets.slice(0, si).filter(x => !x.warm).length + 1;
  const d = active ? '' : 'disabled';
  const stepBtn = (kind, dir, label) => `<button ${d} data-step="${kind}" data-dir="${dir}" data-e="${ei}" data-s="${si}" class="btn w-11 h-12 rounded-lg bg-zinc-800 text-2xl font-bold">${label}</button>`;
  const inp = (kind, val, step) => `<input ${d} data-in="${kind}" data-e="${ei}" data-s="${si}" type="number" inputmode="decimal" min="0" step="${step}" value="${val || ''}" placeholder="0" class="w-full min-w-0 h-12 text-center text-lg font-bold bg-black border border-zinc-700 rounded-lg">`;
  return `<div class="flex items-center gap-1.5 p-1.5 rounded-xl border ${s.warm ? 'border-dashed border-amber-500/60' : 'border-zinc-800'} ${s.done ? 'set-done' : ''}">
    <span class="w-6 text-center text-sm font-extrabold ${s.warm ? 'text-amber-400' : 'text-zinc-400'}" ${s.warm ? 'title="Aquecimento (não conta no volume/PR)"' : ''}>${label}</span>
    <div class="flex items-center flex-1 gap-1 min-w-0">${stepBtn('w', -1, '−')}${inp('w', s.w, 0.5)}${stepBtn('w', 1, '+')}<span class="text-xs text-zinc-500">kg</span></div>
    <div class="flex items-center flex-1 gap-1 min-w-0">${stepBtn('r', -1, '−')}${inp('r', s.r, 1)}${stepBtn('r', 1, '+')}</div>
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

// delegação de eventos
$('exercises').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.info !== undefined) return openInfo(+b.dataset.info);
  if (!session) return;
  if (b.dataset.swap !== undefined) return openSwap(+b.dataset.swap);
  if (b.dataset.step) {
    session.lastIdx = +b.dataset.e;
    const s = session.exercises[+b.dataset.e].sets[+b.dataset.s];
    const k = b.dataset.step, dir = +b.dataset.dir;
    s[k] = Math.max(0, +((s[k] || 0) + dir * (k === 'w' ? 2.5 : 1)).toFixed(2));
    saveSession(); renderTreino();
  }
});
$('exercises').addEventListener('change', e => {
  const t = e.target; if (!session) return;
  const s = session.exercises[+t.dataset.e]?.sets[+t.dataset.s]; if (!s) return;
  if (t.dataset.in) s[t.dataset.in] = Math.max(0, parseFloat(String(t.value).replace(',', '.')) || 0);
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
  $('yesCancel').onclick = () => { session = null; saveSession(); releaseWake(); closeModal(); renderTreino(); tick(); };
};

function startSession() {
  session = {
    day: currentDay, title: dayTitle(currentDay), plan: planDays(), start: Date.now(),
    exercises: dayExercises(currentDay).map(e => ({ baseId: e.id, name: e.name, target: e.sets, reps: e.reps, restSeconds: e.restSeconds, warmup: !!e.warmup, sets: makeSets(e.name, e.sets, e.warmup) }))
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
    return `<label class="flex items-center gap-3 p-3 rounded-xl border border-zinc-700 bg-zinc-900">
        <input type="radio" name="alt" value="${esc(o)}" ${i === 0 ? 'checked' : ''} class="accent-lime-400 w-5 h-5">
        <span class="flex-1 font-semibold">${esc(o)}</span>
        <span class="text-xs text-zinc-400">${l ? fmtNum(l.w) + 'kg x ' + l.r : ''}</span></label>`;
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
  if (!pending) return finishSession();
  openModal(`<h3 class="text-xl font-bold mb-2">Finalizar sessão?</h3>
    <p class="text-zinc-400 mb-4">${pending} série(s) não concluída(s) — elas não contarão no volume nem serão salvas.</p>
    <div class="grid grid-cols-2 gap-2"><button class="btn py-3 rounded-xl bg-zinc-800 font-bold" onclick="closeModal()">Voltar</button>
    <button id="yesFinish" class="btn py-3 rounded-xl bg-red-500 font-bold">Finalizar</button></div>`);
  $('yesFinish').onclick = finishSession;
}

function finishSession() {
  const end = Date.now();
  const totalSets = session.exercises.reduce((n, e) => n + validSets(e).length, 0);
  const exercises = session.exercises
    .map(e => ({ name: e.name, sets: e.sets.filter(s => s.done && !s.warm).map(s => ({ w: s.w, r: s.r })) }))
    .filter(e => e.sets.length);
  const volume = exercises.reduce((v, e) => v + e.sets.reduce((a, s) => a + s.w * s.r, 0), 0);
  const entry = { id: uid(), day: session.day, title: session.title || dayTitle(session.day), plan: session.plan || planDays(), start: session.start, end, duration: end - session.start, volume, exercises };
  const prevHistory = state.history.slice(); // histórico ANTES desta sessão (base de PRs e comparativo)
  if (exercises.length) { state.history.push(entry); histAsc(); save(); }
  session = null; saveSession(); stopRest(); releaseWake();
  renderTreino(); tick();

  if (!exercises.length) {
    return openModal(`<h3 class="text-xl font-bold mb-2">Sessão encerrada</h3>
      <p class="text-zinc-400 mb-4">Nenhuma série concluída; nada foi salvo.</p>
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
  const i = currentExIdx(), e = session.exercises[i];
  const done = validSets(e).filter(s => s.done).length;
  $('hudExName').textContent = e.name;
  $('hudExSets').textContent = `Exercício ${i + 1}/${session.exercises.length} · ${done}/${validSets(e).length} séries`;
  updateWakeUI();
}
$('hudEx').onclick = () => {
  if (!session) return;
  showTab('treino');
  const card = $('ex-card-' + currentExIdx());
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
  renderRest(); tick();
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
    const body = { history: state.history, routine: state.routine, routineVersion: state.routineVersion, updatedAt: state.updatedAt, bodyWeight: state.settings.bodyWeight || null, bodyWeightAt: state.settings.bodyWeightAt || 0, daysPerWeek: state.settings.daysPerWeek || null, daysPerWeekAt: state.settings.daysPerWeekAt || 0 };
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
renderTreino(); tick(); showTab('treino');
if (session) requestWake();
if (state.settings.token && state.settings.gistId && !session) sync(); // puxa dados ao abrir
