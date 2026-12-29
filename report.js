'use strict';
/* =====================================================================
   GymSync — relatório pós-treino: métricas, PRs, texto p/ WhatsApp e card PNG
   Depende de (app.js): state, fmtDur, fmtNum, esc, openModal, closeModal
   Não altera a estrutura do histórico salvo: tudo é calculado na hora.
   ===================================================================== */

const DEFAULT_BODY_WEIGHT = 75;
const epley = (w, r) => w * (1 + r / 30);
const bodyWeightKg = () => { const w = parseFloat(state.settings.bodyWeight); return w > 0 ? w : DEFAULT_BODY_WEIGHT; };
const volumeOf = h => (typeof h.volume === 'number' ? h.volume : h.exercises.reduce((v, e) => v + e.sets.reduce((a, s) => a + s.w * s.r, 0), 0));
const signed = (n, dec = 0) => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(Math.round(n * 10 ** dec) / 10 ** dec).toLocaleString('pt-BR', { maximumFractionDigits: dec });
const bestSetOf = sets => sets.reduce((a, b) => (b.w > a.w || (b.w === a.w && b.r > a.r)) ? b : a);

/** Monta o objeto do relatório. prevHistory = histórico ANTES de salvar esta sessão. */
function buildReport(entry, prevHistory, totalSets) {
  const doneSets = entry.exercises.reduce((n, e) => n + e.sets.length, 0);
  const bw = bodyWeightKg();
  const cardioMin = entry.cardio?.minutes || 0;
  const cardioType = entry.cardio?.type || 'Bike ergométrica';
  const cardioIntensity = entry.cardio?.intensity || 'Moderado 6-7/10';
  // Desconta do tempo de musculação apenas o tempo em que o timer da bike rodou dentro da sessão (evita contar em dobro)
  const timerMs = Math.min(entry.duration, Math.max(0, entry.cardio?.timerMs || 0));
  const liftMs = Math.max(0, entry.duration - timerMs);
  const kcalLift = entry.exercises.length ? Math.round(5.5 * bw * (liftMs / 3600000)) : 0;
  const kcalBike = cardioMin > 0 ? Math.round(7.0 * bw * (cardioMin / 60)) : 0; // ~7.0 METs (bike moderada 6-7/10)
  const kcal = kcalLift + kcalBike;
  const liftMinutes = liftMs / 60000;
  const density = entry.volume > 0 ? Math.round(entry.volume / Math.max(liftMinutes, 1)) : 0; // volume da musculação / min de musculação

  // comparativo com a última sessão do MESMO treino (A/B/C/D)
  const sameDay = prevHistory.filter(h => h.day === entry.day).sort((a, b) => b.start - a.start);
  // prefere a última sessão do mesmo treino E do mesmo plano (3/4 dias); sem plan salvo, usa a última do mesmo treino
  const prevSame = sameDay.find(h => h.plan && h.plan === entry.plan) || sameDay[0];
  let cmp = { first: true };
  if (prevSame) {
    const pv = volumeOf(prevSame), diff = entry.volume - pv;
    cmp = { first: false, diff, pct: pv > 0 ? diff / pv * 100 : null };
  }

  // recordes (só se o exercício já tinha registro prévio)
  const prs = [];
  entry.exercises.forEach(e => {
    const prev = prevHistory.flatMap(h => h.exercises.filter(x => x.name === e.name)).flatMap(x => x.sets);
    if (!prev.length) return;
    const pMax = Math.max(0, ...prev.map(s => s.w)), cMax = Math.max(...e.sets.map(s => s.w));
    if (cMax > pMax) prs.push({ name: e.name, type: 'load', value: cMax, prev: pMax });
    const p1 = Math.max(0, ...prev.map(s => epley(s.w, s.r))), c1 = Math.max(...e.sets.map(s => epley(s.w, s.r)));
    if (c1 > p1 + 1e-9) prs.push({ name: e.name, type: '1rm', value: c1, prev: p1 });
  });

  const d = new Date(entry.start);
  return {
    day: entry.day,
    title: `Treino ${entry.day} — ${entry.title}`,
    shortTitle: `Treino ${entry.day}`, subtitle: entry.title,
    date: d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' }),
    time: d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
    duration: entry.duration, doneSets, totalSets, volume: entry.volume, cmp,
    kcal, kcalLift, kcalBike, cardioMin, cardioType, cardioIntensity,
    bw, density, prs,
    exercises: entry.exercises.map(e => ({ name: e.name, ...bestSetOf(e.sets) }))
  };
}

const cmpText = r => r.cmp.first ? 'Primeira sessão registrada'
  : `${signed(r.cmp.diff)} kg${r.cmp.pct == null ? '' : ` (${signed(r.cmp.pct, 1)}%)`} vs. último ${r.shortTitle}`;
const cmpColor = r => r.cmp.first ? 'text-zinc-400' : r.cmp.diff > 0 ? 'text-lime-400' : r.cmp.diff < 0 ? 'text-red-400' : 'text-zinc-300';
const prLabel = p => p.type === 'load' ? `Maior carga: ${fmtNum(p.value)} kg` : `Maior 1RM est.: ${fmtNum(Math.round(p.value * 10) / 10)} kg`;

const bestSetText = e => e.p > 0 ? `Placa ${e.p} (${fmtNum(e.w)}kg) × ${e.r}` : `${fmtNum(e.w)}kg × ${e.r}`;

/* ---------- Modal ---------- */
let lastReport = null;
function renderReportModal(r) {
  lastReport = r;
  const card = (label, value, sub, subCls = 'text-zinc-400') => `<div class="bg-zinc-900 border border-zinc-800 rounded-xl p-3">
    <p class="text-xs text-zinc-400 font-bold uppercase">${label}</p>
    <p class="text-2xl font-extrabold leading-tight mt-0.5">${value}</p>
    <p class="text-xs mt-1 ${subCls}">${sub}</p></div>`;
  openModal(`<div class="mb-3">
      <p class="text-xs font-extrabold uppercase tracking-wide text-lime-400">Treino finalizado 💪</p>
      <h3 class="text-xl font-extrabold leading-tight">${esc(r.title)}</h3>
      <p class="text-sm text-zinc-400">${r.date} · ${r.time}</p></div>
    <div class="grid grid-cols-2 gap-2 mb-3">
      ${card('Tempo total', `<span class="font-mono">${fmtDur(r.duration)}</span>`, `${r.doneSets}/${r.totalSets} séries${r.cardioMin ? ` · 🚴 ${r.cardioMin} min` : ''}`)}
      ${card('Volume total', `${fmtNum(r.volume)} kg`, esc(cmpText(r)), cmpColor(r))}
      ${card('Calorias est.', `${fmtNum(r.kcal)} kcal`, r.cardioMin ? `${fmtNum(r.kcalLift)} musc. + ${fmtNum(r.kcalBike)} bike (${fmtNum(r.bw)} kg)` : `Estimativa (base: ${fmtNum(r.bw)} kg)`)}
      ${card('Densidade', `${fmtNum(r.density)} kg/min`, 'Volume por minuto')}
    </div>
    ${r.cardioMin ? `<div class="flex items-center justify-between gap-2 bg-sky-950/40 border border-sky-400/40 rounded-xl px-3 py-2 mb-3">
      <span class="text-xs font-bold text-sky-300">🚴 ${esc(r.cardioType)} (${esc(r.cardioIntensity)})</span>
      <span class="text-xs font-extrabold text-sky-400 shrink-0">${r.cardioMin} min · +${fmtNum(r.kcalBike)} kcal</span>
    </div>` : ''}
    <p class="text-xs font-extrabold uppercase tracking-wide text-amber-400 mb-1">🏆 Destaques / recordes</p>
    <div class="flex flex-wrap gap-1.5 mb-3">${r.prs.length ? r.prs.map(p => `
      <span class="text-xs font-bold rounded-full px-2.5 py-1 ${p.type === 'load' ? 'bg-amber-400 text-black' : 'bg-lime-400 text-black'}">${p.type === 'load' ? '🏋️' : '⚡'} ${esc(p.name)} — ${prLabel(p)}</span>`).join('')
      : '<span class="text-sm text-zinc-500">Nenhum recorde desta vez.</span>'}</div>
    <p class="text-xs font-extrabold uppercase tracking-wide text-zinc-400 mb-1">Melhor série por exercício</p>
    <ul class="text-sm space-y-1 mb-3">${r.exercises.length ? r.exercises.map(e => `<li class="flex justify-between gap-3 border-b border-zinc-900 pb-1"><span class="truncate">${esc(e.name)}</span><span class="font-bold shrink-0">${bestSetText(e)}</span></li>`).join('') : '<li class="text-zinc-500">Sessão exclusiva de cardio.</li>'}</ul>
    <p id="finishSync" class="text-xs text-zinc-400 mb-2"></p>
    <div class="sticky -bottom-5 -mx-5 px-5 py-3 bg-zinc-950 border-t border-zinc-800 space-y-2">
      <div class="grid grid-cols-2 gap-2">
        <button id="repCopy" class="btn py-3 rounded-xl bg-zinc-800 border border-zinc-600 font-bold text-sm">Copiar Resumo</button>
        <button id="repPng" class="btn py-3 rounded-xl bg-zinc-800 border border-zinc-600 font-bold text-sm">Salvar Card (PNG)</button>
      </div>
      <button class="btn w-full py-3 rounded-xl bg-lime-400 text-black font-extrabold" onclick="closeModal()">Fechar</button>
    </div>`);
  $('repCopy').onclick = async () => {
    const ok = await copyText(reportText(r));
    flashBtn($('repCopy'), ok ? 'Copiado!' : 'Falhou ao copiar');
  };
  $('repPng').onclick = async () => {
    const b = $('repPng'); flashBtn(b, 'Gerando...', 60000);
    try { const msg = await shareOrDownloadCard(r); flashBtn(b, msg); } catch (e) { flashBtn(b, 'Erro ao gerar'); }
  };
}
function flashBtn(btn, text, ms = 2000) {
  if (!btn.dataset.orig) btn.dataset.orig = btn.textContent;
  btn.textContent = text; clearTimeout(btn._t);
  btn._t = setTimeout(() => { btn.textContent = btn.dataset.orig; }, ms);
}
async function copyText(txt) {
  try { await navigator.clipboard.writeText(txt); return true; } catch (e) { /* fallback abaixo */ }
  try {
    const ta = document.createElement('textarea'); ta.value = txt; ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0'; document.body.appendChild(ta);
    ta.select(); ta.setSelectionRange(0, txt.length);
    const ok = document.execCommand('copy'); ta.remove(); return ok;
  } catch (e) { return false; }
}

/* ---------- Texto (WhatsApp) ---------- */
function reportText(r) {
  const L = [];
  L.push(`🏋️ *GymSync — ${r.title}*`, `📅 ${r.date} ${r.time}`, '');
  L.push(`⏱️ Tempo: ${fmtDur(r.duration)} (${r.doneSets}/${r.totalSets} séries)`);
  if (r.cardioMin) L.push(`🚴 Cardio: ${r.cardioMin} min — ${r.cardioType} (${r.cardioIntensity})`);
  L.push(`📦 Volume: ${fmtNum(r.volume)} kg — ${cmpText(r)}`);
  L.push(`🔥 Calorias: ~${fmtNum(r.kcal)} kcal (${r.cardioMin ? `${fmtNum(r.kcalLift)} musc. + ${fmtNum(r.kcalBike)} bike · ` : ''}base: ${fmtNum(r.bw)} kg)`);
  L.push(`⚡ Densidade: ${fmtNum(r.density)} kg/min`);
  if (r.prs.length) { L.push('', '🏆 *Recordes*'); r.prs.forEach(p => L.push(`• ${p.name} — ${prLabel(p)}`)); }
  if (r.exercises.length) {
    L.push('', '💪 *Exercícios (melhor série)*');
    r.exercises.forEach(e => L.push(`• ${e.name} — ${bestSetText(e)}`));
  }
  return L.join('\n');
}

/* ---------- Card PNG (canvas, 100% offline) ---------- */
function drawReportCard(r) {
  const W = 1080, H = 1920, F = '-apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const c = cv.getContext('2d');
  const LIME = '#a3e635', AMBER = '#fbbf24', RED = '#f87171', GRAY = '#a1a1aa';

  const g = c.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#000000'); g.addColorStop(1, '#101312');
  c.fillStyle = g; c.fillRect(0, 0, W, H);
  c.fillStyle = LIME; c.fillRect(0, 0, W, 14);

  const rr = (x, y, w, h, rad, fill, stroke) => {
    c.beginPath(); c.moveTo(x + rad, y); c.arcTo(x + w, y, x + w, y + h, rad); c.arcTo(x + w, y + h, x, y + h, rad);
    c.arcTo(x, y + h, x, y, rad); c.arcTo(x, y, x + w, y, rad); c.closePath();
    if (fill) { c.fillStyle = fill; c.fill(); } if (stroke) { c.strokeStyle = stroke; c.lineWidth = 2; c.stroke(); }
  };
  const txt = (s, x, y, size, color, weight = 'bold', align = 'left') => {
    c.font = `${weight} ${size}px ${F}`; c.fillStyle = color; c.textAlign = align; c.textBaseline = 'alphabetic'; c.fillText(s, x, y);
  };
  const fit = (s, maxW, size, weight = 'bold') => {
    c.font = `${weight} ${size}px ${F}`;
    if (c.measureText(s).width <= maxW) return s;
    while (s.length > 1 && c.measureText(s + '…').width > maxW) s = s.slice(0, -1);
    return s + '…';
  };

  // cabeçalho
  txt('GymSync', 70, 140, 64, LIME, '800');
  txt('TREINO FINALIZADO', W - 70, 140, 30, GRAY, 'bold', 'right');
  txt(r.shortTitle, 70, 330, 150, '#ffffff', '800');
  txt(fit(r.subtitle, W - 140, 62), 70, 410, 62, '#e4e4e7');
  txt(`${r.date}  ·  ${r.time}`, 70, 480, 42, GRAY, 'normal');

  // 4 cards de métricas
  const SKY = '#38bdf8';
  const cw = 470, ch = 330, gap = 40, x0 = 70, y0 = 560;
  const cards = [
    { l: 'TEMPO TOTAL', v: fmtDur(r.duration), s: r.cardioMin
      ? [[`${r.doneSets}/${r.totalSets} séries`, GRAY], [`Bike: ${r.cardioMin} min concluídos`, SKY]]
      : [[`${r.doneSets}/${r.totalSets} séries`, GRAY]] },
    { l: 'VOLUME TOTAL', v: `${fmtNum(r.volume)} kg`, s: r.cmp.first ? [['Primeira sessão registrada', GRAY]] :
      [[`${signed(r.cmp.diff)} kg${r.cmp.pct == null ? '' : ` (${signed(r.cmp.pct, 1)}%)`}`, r.cmp.diff > 0 ? LIME : r.cmp.diff < 0 ? RED : '#d4d4d8'], [`vs. último ${r.shortTitle}`, GRAY]] },
    { l: 'CALORIAS EST.', v: `${fmtNum(r.kcal)} kcal`, s: r.cardioMin
      ? [[`${fmtNum(r.kcalLift)} musc. + ${fmtNum(r.kcalBike)} bike`, SKY], [`Base: ${fmtNum(r.bw)} kg`, GRAY]]
      : [[`Estimativa (base: ${fmtNum(r.bw)} kg)`, GRAY]] },
    { l: 'DENSIDADE', v: `${fmtNum(r.density)} kg/min`, s: [['Volume por minuto', GRAY]] }
  ];
  cards.forEach((k, i) => {
    const x = x0 + (i % 2) * (cw + gap), y = y0 + Math.floor(i / 2) * (ch + gap);
    rr(x, y, cw, ch, 28, '#18181b', '#27272a');
    txt(k.l, x + 36, y + 70, 30, GRAY);
    let size = 76; c.font = `800 ${size}px ${F}`; while (c.measureText(k.v).width > cw - 72 && size > 40) { size -= 4; c.font = `800 ${size}px ${F}`; }
    txt(k.v, x + 36, y + 170, size, '#ffffff', '800');
    k.s.forEach(([s, col], j) => txt(fit(s, cw - 72, 30, 'normal'), x + 36, y + 235 + j * 44, 30, col, 'normal'));
  });

  // recordes
  let y = y0 + 2 * ch + gap + 110;
  txt('RECORDES', 70, y, 44, AMBER, '800');
  y += 30;
  if (!r.prs.length) {
    txt('Sem recordes desta vez — constância também conta.', 70, y + 60, 36, GRAY, 'normal');
  } else {
    const MAX = 6;
    r.prs.slice(0, MAX).forEach((p, i) => {
      const yy = y + 70 + i * 82;
      rr(70, yy - 46, W - 140, 66, 16, '#18181b');
      c.fillStyle = p.type === 'load' ? AMBER : LIME; c.beginPath(); c.arc(106, yy - 13, 11, 0, Math.PI * 2); c.fill();
      const val = p.type === 'load' ? `${fmtNum(p.value)} kg` : `1RM ${fmtNum(Math.round(p.value * 10) / 10)} kg`;
      c.font = `bold 34px ${F}`; const vw = c.measureText(val).width;
      txt(fit(p.name, W - 140 - 100 - vw - 40, 34), 134, yy - 1, 34, '#ffffff');
      txt(val, W - 70 - 24, yy - 1, 34, p.type === 'load' ? AMBER : LIME, 'bold', 'right');
    });
    if (r.prs.length > MAX) txt(`+${r.prs.length - MAX} recordes`, 70, y + 70 + MAX * 82 + 10, 32, GRAY, 'normal');
  }

  txt('gymsync · treino com dados', W / 2, H - 70, 30, '#52525b', 'normal', 'center');
  return cv;
}

async function shareOrDownloadCard(r) {
  const cv = drawReportCard(r);
  const blob = await new Promise((res, rej) => cv.toBlob(b => b ? res(b) : rej(new Error('toBlob')), 'image/png'));
  const name = `gymsync-treino-${r.day}-${r.date.split('/').reverse().join('-')}.png`;
  const file = new File([blob], name, { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: `GymSync — ${r.title}` }); return 'Compartilhado!'; }
    catch (e) { if (e && e.name === 'AbortError') return 'Cancelado'; /* outro erro: cai no download */ }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return 'Card salvo!';
}
