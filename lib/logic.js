/* Shared logic for the browser (window.Logic) and the server (require). No dependencies. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Logic = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const DAY = 86400000;
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  /* Presets used when adding a tank, or applied to an existing one from Settings.
   * Targets are common hobbyist starting points, not rules; edit them per tank.
   * maxDaily: optional largest change per day before a "swing" alert (stability
   * matters more than the exact number, above all for alkalinity). */
  const REEF_COMMON = {
    ca: { key: 'ca', label: 'Calcium', unit: 'ppm', dp: 0, maxDaily: 25 },
    po4: { key: 'po4', label: 'Phosphate', unit: 'ppm', dp: 2 },
    no3: { key: 'no3', label: 'Nitrate', unit: 'ppm', dp: 1 },
    alk: { key: 'alk', label: 'Alkalinity', unit: 'dKH', dp: 1, maxDaily: 1 },
    mg: { key: 'mg', label: 'Magnesium', unit: 'ppm', dp: 0 },
    sal: { key: 'sal', label: 'Salinity', unit: 'SG', dp: 3 },
  };
  const reefParams = (t) => Object.entries(t).map(([k, [low, high]]) => Object.assign({}, REEF_COMMON[k], { low, high }));
  const TANK_PRESETS = {
    reef: {
      label: 'Reef: mixed / LPS', rodi: true,
      params: reefParams({ ca: [400, 450], po4: [0.03, 0.15], no3: [2, 15], alk: [8, 10], mg: [1250, 1400], sal: [1.025, 1.026] }),
    },
    reef_sps: {
      label: 'Reef: SPS-dominant', rodi: true,
      // Lower alk is the safer default; higher alk (10-12) works only with measurable nutrients.
      params: reefParams({ ca: [410, 450], po4: [0.02, 0.08], no3: [1, 5], alk: [7, 9], mg: [1300, 1400], sal: [1.025, 1.026] }),
    },
    freshwater: {
      label: 'Freshwater', rodi: false,
      params: [
        { key: 'ph', label: 'pH', unit: '', low: 6.8, high: 7.8, dp: 1 },
        { key: 'gh', label: 'GH', unit: 'dGH', low: 4, high: 12, dp: 0 },
        { key: 'kh', label: 'KH', unit: 'dKH', low: 3, high: 8, dp: 0 },
        { key: 'nh3', label: 'Ammonia', unit: 'ppm', low: 0, high: 0.25, dp: 2 },
        { key: 'no2', label: 'Nitrite', unit: 'ppm', low: 0, high: 0.25, dp: 2 },
        { key: 'no3', label: 'Nitrate', unit: 'ppm', low: 0, high: 20, dp: 0 },
      ],
    },
    african_cichlid: {
      label: 'African cichlid', rodi: false,
      params: [
        { key: 'ph', label: 'pH', unit: '', low: 7.8, high: 8.6, dp: 1 },
        { key: 'gh', label: 'GH', unit: 'dGH', low: 10, high: 18, dp: 0 },
        { key: 'kh', label: 'KH', unit: 'dKH', low: 10, high: 18, dp: 0 },
        { key: 'no3', label: 'Nitrate', unit: 'ppm', low: 0, high: 20, dp: 0 },
      ],
    },
    custom: { label: 'Custom (no parameters)', rodi: false, params: [] },
  };
  const clone = (o) => JSON.parse(JSON.stringify(o));
  function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'x'; }
  function uniqueKey(base, taken) { let k = slug(base), n = 2; const set = new Set(taken); while (set.has(k)) k = `${slug(base)}_${n++}`; return k; }
  function makeTank(name, presetKey, existingIds) {
    const pr = TANK_PRESETS[presetKey] || TANK_PRESETS.custom;
    return { id: uniqueKey(name, existingIds || []), name: String(name).trim(), volume: null, kind: presetKey, trackGfo: /^reef/.test(presetKey), params: clone(pr.params), doses: [] };
  }

  const isReef = (t) => !!t && /^reef/.test(t.kind || '');
  /* Natural seawater (NSW), approximate, at 35 ppt. Shown as a reference on reef
   * charts only; it is not a target (reef tanks usually run alk and nutrients above it). */
  const SEAWATER = {
    alk: { unit: 'dKH', low: 6.4, high: 7.5 },
    ca: { unit: 'ppm', low: 400, high: 420 },
    mg: { unit: 'ppm', low: 1260, high: 1320 },
    no3: { unit: 'ppm', low: 0, high: 0.5 },
    po4: { unit: 'ppm', low: 0, high: 0.07 },
    sal: { unit: 'SG', low: 1.025, high: 1.026 },
    ph: { unit: '', low: 8.0, high: 8.3 },
  };
  /** Seawater reference band for a tank's parameter, or null (non-reef tank, unknown key, or a different unit). */
  function seawaterRef(tank, p) {
    const r = isReef(tank) && SEAWATER[p.key];
    return r && r.unit === (p.unit || '') ? { low: r.low, high: r.high } : null;
  }
  /**
   * Copy a preset's targets onto an existing tank's matching parameters (by key).
   * Parameters the preset doesn't know are left alone; nothing is added or removed.
   * Returns [{key, label, from:[low,high], to:[low,high]}] for the ones that changed.
   */
  function applyPreset(tank, presetKey) {
    const pr = TANK_PRESETS[presetKey]; if (!pr) return [];
    const changes = [];
    tank.params.forEach((p) => {
      const q = pr.params.find((x) => x.key === p.key);
      if (!q || (q.unit || '') !== (p.unit || '')) return;
      if (p.low !== q.low || p.high !== q.high) changes.push({ key: p.key, label: p.label, from: [p.low, p.high], to: [q.low, q.high] });
      p.low = q.low; p.high = q.high; p.maxDaily = q.maxDaily ?? null;
    });
    tank.kind = presetKey;
    return changes;
  }
  /** Change per day between the last two readings, if it exceeds p.maxDaily. Readings 14+ days apart are not compared. */
  function swing(p, prev, last) {
    if (p.maxDaily == null || !prev || !last) return null;
    const days = Math.max(1, daysBetween(prev.date, last.date));
    if (days >= 14) return null;
    const delta = last.values[p.key] - prev.values[p.key], perDay = Math.abs(delta) / days;
    return perDay > p.maxDaily ? { delta, days, perDay } : null;
  }

  const DEFAULT_CONFIG = {
    tanks: [],
    rodi: { wasteRatio: 3, tdsLimit: 1, tdsStaleDays: 30, warnPct: 80 },
  };
  /* Generic RODI stages created on first start. */
  const DEFAULT_FILTERS = [
    { id: 'sediment', order: 1, name: 'Sediment pre-filter', lifeDays: 180, lifeGallons: null, basis: 'feed', tdsCheck: false, installed: null, history: [], notes: 'Typical 3–6 months; sooner if output pressure drops or it turns brown.' },
    { id: 'carbon', order: 2, name: 'Carbon block', lifeDays: 180, lifeGallons: null, basis: 'feed', tdsCheck: false, installed: null, history: [], notes: 'Protects the membrane from chlorine/chloramine. Add the rated gallons from the cartridge spec.' },
    { id: 'membrane', order: 3, name: 'RO membrane', lifeDays: 730, lifeGallons: null, basis: 'product', tdsCheck: false, installed: null, history: [], notes: 'Typical 2–3 years. Rising TDS before the DI stage (rejection below ~95%) is the real signal.' },
    { id: 'di', order: 4, name: 'DI resin', lifeDays: null, lifeGallons: null, basis: 'product', tdsCheck: true, installed: null, history: [], notes: 'Replace when TDS out rises above the limit (or the resin changes colour).' },
  ];

  const toMs = (d) => { const [y, m, dd] = d.split('-').map(Number); return Date.UTC(y, m - 1, dd); };
  const msToStr = (ms) => new Date(ms).toISOString().slice(0, 10);
  const daysBetween = (a, b) => Math.round((toMs(b) - toMs(a)) / DAY);
  const fmtDate = (d) => { if (!d) return '—'; const [y, m, dd] = d.split('-').map(Number); return `${MON[m - 1]} ${dd}, ${y}`; };
  const fmtNum = (v, dp) => (v == null || isNaN(v) ? '—' : Number(v).toLocaleString('en-CA', { minimumFractionDigits: dp ?? 0, maximumFractionDigits: dp ?? 2 }));
  /** YYYY-MM-DD in a given IANA time zone (or the runtime's local zone). */
  function todayIn(tz) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz || undefined, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
    const g = (t) => parts.find((p) => p.type === t).value;
    return `${g('year')}-${g('month')}-${g('day')}`;
  }

  const cfgOf = (ctx) => ctx.config || DEFAULT_CONFIG;
  const tankOf = (ctx, id) => cfgOf(ctx).tanks.find((t) => t.id === id) || cfgOf(ctx).tanks[0] || null;
  const rodiOf = (ctx) => Object.assign({}, DEFAULT_CONFIG.rodi, cfgOf(ctx).rodi || {});

  function status(p, v) {
    if (v == null) return 'na';
    if (p.low != null && v < p.low) return 'low';
    if (p.high != null && v > p.high) return 'high';
    return 'ok';
  }
  const tracksGfo = (t) => !!t && (t.trackGfo != null ? t.trackGfo : isReef(t));
  /** Gallons of a water change on an entry (converts % using the tank volume); null if unknown. */
  function entryWcGallons(ctx, e) {
    const wc = e && e.waterChange; if (!wc) return null;
    if (wc.gallons != null) return Number(wc.gallons);
    const t = tankOf(ctx, e.tank); const vol = t && t.volume;
    return vol && wc.percent != null ? Math.round((vol * wc.percent) / 100 * 10) / 10 : null;
  }
  function wcText(wc, gal) {
    if (!wc) return '';
    if (wc.gallons != null) return `${fmtNum(wc.gallons, 1)} gal`;
    if (wc.percent != null) return `${fmtNum(wc.percent, 0)}%${gal != null ? ` (${fmtNum(gal, 1)} gal)` : ''}`;
    return 'yes';
  }
  /**
   * Older data kept water changes and GFO as events; move them into the dedicated
   * waterChange {gallons, percent} and gfo {grams} fields. Idempotent.
   */
  function normalizeEntry(e) {
    const out = clone(e);
    out.values = out.values || {}; out.doses = out.doses || {};
    let wc = out.waterChange ? Object.assign({}, out.waterChange) : null;
    let gfo = out.gfo ? Object.assign({}, out.gfo) : null;
    const add = (o, k, v) => { if (v != null && !isNaN(v)) o[k] = (o[k] != null ? Number(o[k]) : 0) + Number(v); };
    out.events = (out.events || []).filter((ev) => {
      if (ev.type === 'water_change') { wc = wc || {}; add(wc, 'gallons', ev.gallons); add(wc, 'percent', ev.percent); return false; }
      if (ev.type === 'rowaphos' || ev.type === 'gfo') { gfo = gfo || {}; add(gfo, 'grams', ev.grams); return false; }
      return true;
    });
    if (wc) out.waterChange = wc; else delete out.waterChange;
    if (gfo) out.gfo = gfo; else delete out.gfo;
    out.note = out.note || '';
    return out;
  }
  /** Days before a water change that its RODI water is assumed to have been made. */
  const RODI_LEAD_DAYS = 2;
  /**
   * The RODI log records production: one row per batch made (gallons and/or TDS readings),
   * whatever the water is for. Older versions wrote one "auto" row per water change and
   * typed rows (topoff/other/tds). This converts a stored row to the current shape:
   * auto rows become "history" rows dated RODI_LEAD_DAYS before the water change.
   * Returns the same object if nothing changes.
   */
  function migrateRodiRow(d) {
    if (d.source === 'auto') {
      const made = msToStr(toMs(d.date) - RODI_LEAD_DAYS * DAY);
      const out = { date: made, gallons: d.gallons ?? null, source: 'history', note: `Estimated: made for the ${d.date} water change` };
      return out;
    }
    if (d.kind === undefined && d.tank === undefined && d.entryId === undefined && d.source) return d;
    const { kind, tank, entryId, ...rest } = d;
    if (!rest.source) rest.source = 'manual';
    return rest;
  }
  /**
   * Estimated top-off rows for a period before RODI production was logged: one row per
   * 7 days (the last may be shorter), dated at the start of its period, from..to inclusive.
   */
  function backfillRows(from, to, perDay) {
    const out = [], end = toMs(to);
    for (let t = toMs(from); t <= end; t += 7 * DAY) {
      const last = Math.min(t + 6 * DAY, end), n = Math.round((last - t) / DAY) + 1;
      out.push({ date: msToStr(t), coversTo: msToStr(last), gallons: Math.round(perDay * n * 100) / 100, source: 'history', backfill: true,
        note: `Estimated top-off: ${perDay} gal/day × ${n} day${n === 1 ? '' : 's'}` });
    }
    return out;
  }
  function evText(ev) {
    if (ev.type === 'water_change') return ev.gallons != null ? `Water change ${fmtNum(ev.gallons, 0)} gal` : ev.percent != null ? `Water change ${fmtNum(ev.percent, 0)}%` : 'Water change';
    if (ev.type === 'rowaphos' || ev.type === 'gfo') return `GFO ${fmtNum(ev.grams, 0)} g`;
    if (ev.type === 'maintenance') return `Maintenance: ${ev.text}`;
    return ev.text;
  }

  /**
   * How far through its life a RODI stage is.
   * ctx: {config, entries, rodiLogs, today}
   */
  function filterUsage(ctx, f) {
    if (!f.installed) return null;
    const r = rodiOf(ctx), today = ctx.today;
    const days = Math.max(0, daysBetween(f.installed, today));
    const hasGal = (l) => l.gallons != null && l.gallons !== '' && Number(l.gallons) > 0;
    const since = ctx.rodiLogs.filter((l) => l.date >= f.installed && l.date <= today && hasGal(l));
    const logged = since.reduce((a, l) => a + Number(l.gallons), 0);
    const estimated = since.filter((l) => l.source === 'history').reduce((a, l) => a + Number(l.gallons), 0);
    const breakdown = { logged: logged - estimated, estimated };
    const product = logged;
    const gal = f.basis === 'feed' ? product * (1 + (Number(r.wasteRatio) || 0)) : product;
    const pDays = f.lifeDays ? days / f.lifeDays : 0;
    const pGal = f.lifeGallons ? gal / f.lifeGallons : 0;
    let tdsOver = null, tdsWarn = null, tdsStale = null, lastTds = null;
    if (f.tdsCheck) {
      lastTds = [...ctx.rodiLogs].filter((l) => l.date >= f.installed && l.date <= today && l.tdsOut != null && l.tdsOut !== '')
        .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).pop() || null;
      const limit = Number(r.tdsLimit);
      if (lastTds && Number(lastTds.tdsOut) > limit) tdsOver = lastTds;
      else if (lastTds && limit > 0 && Number(lastTds.tdsOut) >= limit / 2) tdsWarn = lastTds;
      const staleAfter = Number(r.tdsStaleDays) || 0;
      const age = daysBetween(lastTds ? lastTds.date : f.installed, today);
      if (staleAfter > 0 && age > staleAfter) tdsStale = { days: age, last: lastTds ? lastTds.date : null };
    }
    const pct = Math.max(pDays, pGal);
    let due = null;
    if (f.lifeDays) due = toMs(f.installed) + f.lifeDays * DAY;
    if (f.lifeGallons && days > 3 && gal > 0) {
      const rate = gal / days, remain = f.lifeGallons - gal;
      const gDue = toMs(today) + Math.max(0, remain / rate) * DAY;
      due = due ? Math.min(due, gDue) : gDue;
    }
    const warn = (r.warnPct || 80) / 100;
    const st = pct >= 1 || tdsOver ? 'crit' : pct >= warn || tdsWarn || tdsStale ? 'warn' : 'ok';
    return { days, gal, product, breakdown, pDays, pGal, pct, st, due, tdsOver, tdsWarn, tdsStale, lastTds, driver: pGal > pDays ? 'usage' : 'time' };
  }

  /** Structured alerts: [{lvl:'crit'|'warn'|'info', kind, title, detail}] */
  function filterAlerts(ctx, filters) {
    const out = [];
    filters.forEach((f) => {
      const u = filterUsage(ctx, f);
      if (!u) { out.push({ lvl: 'info', kind: 'filter', title: f.name, detail: 'set the install date to start tracking.' }); return; }
      if (u.st === 'crit') out.push({ lvl: 'crit', kind: 'filter', title: `Replace ${f.name}`, detail: u.tdsOver ? `TDS out read ${u.tdsOver.tdsOut} ppm on ${fmtDate(u.tdsOver.date)}` : `${Math.round(u.pct * 100)}% of rated ${u.driver === 'usage' ? 'capacity' : 'life'} used` });
      else if (u.st === 'warn') {
        const warn = (rodiOf(ctx).warnPct || 80) / 100, parts = [];
        if (u.pct >= warn) parts.push(`${Math.round(u.pct * 100)}% used` + (u.due ? `, projected ${fmtDate(msToStr(u.due))}` : ''));
        if (u.tdsWarn) parts.push(`TDS out ${u.tdsWarn.tdsOut} ppm on ${fmtDate(u.tdsWarn.date)}, limit ${rodiOf(ctx).tdsLimit}`);
        if (u.tdsStale) parts.push(u.tdsStale.last ? `no TDS reading in ${u.tdsStale.days} days` : `no TDS reading since install (${u.tdsStale.days} days)`);
        const title = u.pct >= warn || u.tdsWarn ? `${f.name} due soon` : `${f.name}: TDS check due`;
        out.push({ lvl: 'warn', kind: 'filter', title, detail: parts.join('; ') });
      }
    });
    return out;
  }
  function paramAlerts(ctx, tankId) {
    const t = tankOf(ctx, tankId), out = [];
    if (!t) return out;
    const es = ctx.entries.filter((e) => e.tank === t.id).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    t.params.forEach((p) => {
      const withV = es.filter((e) => e.values && e.values[p.key] != null);
      const last = withV[withV.length - 1];
      if (!last) return;
      const v = last.values[p.key], st = status(p, v);
      const sw = swing(p, withV[withV.length - 2], last);
      if (sw) out.push({ lvl: 'warn', kind: 'swing', title: `${t.name} ${p.label} swung ${sw.delta > 0 ? '+' : ''}${fmtNum(sw.delta, p.dp)} ${p.unit}`.trim(), detail: `${sw.days === 1 ? 'in 1 day' : `over ${sw.days} days (${fmtNum(sw.perDay, (p.dp ?? 1) + 1)}/day)`}, limit ${fmtNum(p.maxDaily, p.dp)}/day; now ${fmtNum(v, p.dp)} on ${fmtDate(last.date)}` });
      if (st !== 'ok') out.push({ lvl: 'warn', kind: 'param', title: `${t.name} ${p.label} ${st === 'high' ? 'above' : 'below'} target`, detail: `${fmtNum(v, p.dp)} ${p.unit} on ${fmtDate(last.date)} (target ${fmtNum(p.low, p.dp)}–${fmtNum(p.high, p.dp)})` });
    });
    return out;
  }

  /* ------------------------------------------------------------------ auto dosing
   * A dosing pump is a schedule on the product, not log entries:
   *   dose.auto = {
   *     rates:  [{from, perDay}]    amount per day from that date on; 0 = paused
   *     checks: [{date, before, after, calibrated, note}]  container levels; after = level once topped up
   *     levelUnit: 'g' | dose unit  'g' = the container is weighed (1 g is counted as 1 ml)
   *     emptyLevel, lowDays, calDays
   *   }
   * Daily amounts are worked out from the schedule; doses typed into the log are extras on top.
   */
  const AUTO_DEFAULTS = { levelUnit: 'g', emptyLevel: null, lowDays: 7, calDays: 90 };
  const has = (v) => v != null && v !== '';
  const autoOf = (d) => Object.assign({}, AUTO_DEFAULTS, { rates: [], checks: [] }, (d && d.auto) || {});
  const sortedByDate = (a) => [...a].sort((x, y) => (x.date || x.from).localeCompare(y.date || y.from));
  const hasAuto = (d) => autoOf(d).rates.length > 0;
  /** Scheduled amount per day on a date (0 before the start or while paused). */
  function autoRate(d, date) {
    let r = 0;
    for (const x of sortedByDate(autoOf(d).rates)) { if (x.from > date) break; r = Number(x.perDay) || 0; }
    return r;
  }
  /** Scheduled doses as [{date, v}], from..to inclusive; days with nothing scheduled are left out. */
  function autoDaily(d, from, to) {
    const rates = sortedByDate(autoOf(d).rates), out = [];
    if (!rates.length) return out;
    for (let t = Math.max(toMs(from), toMs(rates[0].from)); t <= toMs(to); t += DAY) {
      const date = msToStr(t), v = autoRate(d, date);
      if (v > 0) out.push({ date, v });
    }
    return out;
  }
  /** Scheduled total from the day of `a` up to, not including, the day of `b`. */
  const autoTotal = (d, a, b) => (a < b ? autoDaily(d, a, msToStr(toMs(b) - DAY)).reduce((s, x) => s + x.v, 0) : 0);
  /** Rate changes for chart markers: [{date, text}]. */
  function autoChanges(d) {
    let prev = null;
    return sortedByDate(autoOf(d).rates).map((r) => {
      const v = Number(r.perDay) || 0, u = d.unit ? ` ${d.unit}` : '';
      const text = v === 0 ? `${d.label}: auto dosing paused` : `${d.label}: auto dosing ${prev ? `${fmtNum(prev)} → ` : ''}${fmtNum(v)}${u}/day`;
      prev = v; return { date: r.from, text };
    });
  }
  /**
   * Container checks with what the pump delivered since the last baseline (a top-up, a
   * calibration or the first check) against the schedule. Checks are dated by day only and
   * a kitchen scale reads to about 1 g, so `off` needs 7+ days and a gap over both 15% and 2 units.
   */
  function autoChecks(d) {
    let base = null;
    return sortedByDate(autoOf(d).checks).map((c) => {
      const out = Object.assign({}, c, { cmp: null });
      if (base && has(c.before) && Number(c.before) > base.level) base = null; // fuller than before: a top-up nobody logged
      if (base && has(c.before)) {
        const days = daysBetween(base.date, c.date), expected = autoTotal(d, base.date, c.date), delivered = base.level - Number(c.before);
        if (days > 0 && expected > 0) {
          const diff = delivered - expected;
          out.cmp = { since: base.date, days, expected, delivered, pct: diff / expected, enough: days >= 7, off: days >= 7 && Math.abs(diff) > Math.max(0.15 * expected, 2) };
        }
      }
      const level = has(c.after) ? Number(c.after) : has(c.before) ? Number(c.before) : null;
      if (c.calibrated && level == null) base = null;
      else if (level != null && (!base || has(c.after) || c.calibrated)) base = { date: c.date, level };
      return out;
    });
  }
  /** Current state of an auto-dosed product, or null if it has no schedule. */
  function autoStatus(d, today) {
    if (!hasAuto(d)) return null;
    const a = autoOf(d), rates = sortedByDate(a.rates), checks = autoChecks(d).filter((c) => c.date <= today);
    const current = rates.filter((r) => r.from <= today).pop() || null;
    const next = rates.find((r) => r.from > today) || null;
    const perDay = current ? Number(current.perDay) || 0 : 0;
    const lastLevel = checks.filter((c) => has(c.after) || has(c.before)).pop() || null;
    const empty = has(a.emptyLevel) ? Number(a.emptyLevel) : a.levelUnit === 'g' ? null : 0;
    let remaining = null, daysLeft = null, emptyOn = null;
    if (lastLevel && empty != null) {
      const lv = Number(has(lastLevel.after) ? lastLevel.after : lastLevel.before);
      remaining = Math.max(0, lv - empty - autoTotal(d, lastLevel.date, today));
      if (perDay > 0) { daysLeft = Math.floor(remaining / perDay + 1e-9); emptyOn = msToStr(toMs(today) + daysLeft * DAY); }
    }
    const lastCmp = checks.filter((c) => c.cmp).pop() || null;
    const calibratedOn = (checks.filter((c) => c.calibrated).pop() || {}).date || null;
    const calDays = Number(a.calDays) || 0, calBase = calibratedOn || rates[0].from;
    const calDue = calDays > 0 && perDay > 0 ? msToStr(toMs(calBase) + calDays * DAY) : null;
    // A comparison from before the latest calibration no longer describes the pump.
    const cmp = lastCmp && !(calibratedOn && calibratedOn >= lastCmp.date) ? lastCmp.cmp : null;
    return { perDay, since: current ? current.from : null, next, remaining, daysLeft, emptyOn, lastLevel, needsEmpty: Boolean(lastLevel) && empty == null, cmp, calibratedOn, calDue };
  }
  function doserAlerts(ctx, tankId) {
    const t = tankOf(ctx, tankId), out = [];
    ((t && t.doses) || []).forEach((d) => {
      const s = autoStatus(d, ctx.today); if (!s || !s.perDay) return;
      const name = `${t.name} ${d.label}`, u = d.unit ? ` ${d.unit}` : '', add = (lvl, title, detail) => out.push({ lvl, kind: 'doser', title, detail });
      if (s.daysLeft != null && s.daysLeft <= 0) add('crit', `${name} container should be empty`, `refill it and log the new level (last checked ${fmtDate(s.lastLevel.date)})`);
      else if (s.daysLeft != null && s.daysLeft <= Number(autoOf(d).lowDays)) add('warn', `${name} running low`, `about ${fmtNum(s.remaining, 0)}${u} left, ${s.daysLeft} day${s.daysLeft === 1 ? '' : 's'} at ${fmtNum(s.perDay)}${u}/day`);
      if (s.cmp && s.cmp.off) add('warn', `${name} doser is ${s.cmp.pct > 0 ? 'over' : 'under'}-dosing`, `delivered about ${fmtNum(s.cmp.delivered, 1)}${u} in ${s.cmp.days} days, scheduled ${fmtNum(s.cmp.expected, 1)}${u}; check the calibration and tubing`);
      if (s.calDue && s.calDue <= ctx.today) add('warn', `${name} doser calibration due`, s.calibratedOn ? `last calibrated ${fmtDate(s.calibratedOn)}` : 'no calibration logged yet');
    });
    return out;
  }

  /* ------------------------------------------------------------------ import (paste / CSV) */
  const ALIASES = {
    ca: ['calcium', 'ca'], po4: ['phosphate', 'po4', 'phos'], no3: ['nitrate', 'no3'], no2: ['nitrite', 'no2'],
    nh3: ['ammonia', 'nh3', 'nh4'], alk: ['alkalinity', 'alk', 'dkh'], kh: ['kh', 'carbonatehardness'],
    gh: ['gh', 'generalhardness'], ph: ['ph'], mg: ['magnesium', 'mg'], sal: ['salinity', 'sg', 'specificgravity'],
    k: ['potassium', 'k'], temp: ['temperature', 'temp'],
  };
  const norm = (s) => String(s || '').toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9]/g, '');
  const unitOf = (h) => { const m = String(h || '').match(/\(([^)]+)\)/); return m ? m[1].trim() : ''; };
  const cleanLabel = (h) => String(h || '').replace(/\(.*?\)/g, '').replace(/\s+/g, ' ').trim();

  function parseTable(text) {
    const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    const tab = lines.some((l) => l.includes('\t'));
    if (tab) return lines.map((l) => l.split('\t').map((c) => c.trim()));
    // CSV with quotes
    const rows = []; let row = [], cell = '', q = false; const src = lines.join('\n');
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (q) { if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
      else if (ch === '"') q = true;
      else if (ch === ',') { row.push(cell.trim()); cell = ''; }
      else if (ch === '\n') { row.push(cell.trim()); rows.push(row); row = []; cell = ''; }
      else cell += ch;
    }
    row.push(cell.trim()); rows.push(row);
    return rows;
  }
  const pad = (n) => String(n).padStart(2, '0');
  function parseDate(s) {
    s = String(s || '').trim(); if (!s) return null;
    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/);
    if (m) return valid(+m[1], +m[2], +m[3]);
    m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
    if (m) { let a = +m[1], b = +m[2]; if (a > 12) [a, b] = [b, a]; return valid(+m[3], a, b); }
    if (/[a-z]/i.test(s) && /\d{4}/.test(s)) { const d = new Date(s); if (!isNaN(d)) return valid(d.getFullYear(), d.getMonth() + 1, d.getDate()); }
    return null;
    function valid(y, mo, d) { return y > 1990 && y < 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? `${y}-${pad(mo)}-${pad(d)}` : null; }
  }
  function parseNum(s) {
    const t = String(s ?? '').trim().replace(/,/g, '').replace(/^[<>~≈]\s*/, '');
    if (t === '') return { empty: true };
    if (/^-?\d+(\.\d+)?$/.test(t) || /^-?\.\d+$/.test(t)) return { v: Number(t) };
    let m = t.match(/^(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)$/);
    if (m) return { v: (Number(m[1]) + Number(m[2])) / 2, note: `read as ${t}` };
    if (parseDate(t)) return { date: true };
    return { text: t };
  }
  /** Turn free text into structured events/doses where possible. */
  function classifyText(text, doses, onUnknownDose) {
    const t = String(text || '').trim(); const out = { events: [], doses: {} };
    if (!t) return out;
    let m;
    if ((m = t.match(/(\d+(?:\.\d+)?)\s*(?:us\s*)?gal(?:lon)?s?\.?\s+(?:of\s+)?water\s*change/i))) out.events.push({ type: 'water_change', gallons: Number(m[1]) });
    else if ((m = t.match(/(\d+(?:\.\d+)?)\s*%\s*water\s*change/i))) out.events.push({ type: 'water_change', percent: Number(m[1]) });
    else if ((m = t.match(/(\d+(?:\.\d+)?)\s*(?:l|litres?|liters?)\s+water\s*change/i))) out.events.push({ type: 'water_change', gallons: Math.round(Number(m[1]) / 3.785 * 10) / 10 });
    else if (/water\s*change/i.test(t)) out.events.push({ type: 'water_change' });
    if ((m = t.match(/(\d+(?:\.\d+)?)\s*g\s+(?:of\s+)?(?:new\s+)?(?:rowa\w*|gfo|phosban|phosguard)/i))) out.events.push({ type: 'gfo', grams: Number(m[1]) });
    else if (/\b(?:replaced?|changed?|new)\b.*\b(?:gfo|rowa\w*)\b/i.test(t)) out.events.push({ type: 'gfo' });
    const re = /(?:\b(add(?:ed)?|dosed?)\s+)?(\d+(?:\.\d+)?)\s*(ml|g|drops?|caps?)\s+(?:of\s+)?([a-z][a-z0-9 \-]*?)(?=\s*(?:,|;|\.|\band\b|$))/gi;
    while ((m = re.exec(t))) {
      if (/^(?:new\s+)?(?:rowa|gfo|phosban|phosguard)/i.test(m[4])) continue;
      const name = norm(m[4]);
      let d = (doses || []).find((x) => { const n = norm(x.label); return n && (n === name || n.includes(name) || name.includes(n)); });
      // "Added 30g of buffer" for a product the tank doesn't track yet: create it.
      if (!d && m[1] && onUnknownDose) d = onUnknownDose(m[4].trim(), m[3].toLowerCase());
      if (d) out.doses[d.key] = (out.doses[d.key] || 0) + Number(m[2]);
    }
    if (!out.events.length && !Object.keys(out.doses).length) out.events.push(/filter|service|clean/i.test(t) && t.length < 60 ? { type: 'maintenance', text: t } : { type: 'note', text: t });
    return out;
  }
  const isHeaderRow = (r) => r.some((c) => c && parseNum(c).text !== undefined && !parseDate(c));
  /** Guess what each pasted column is for this tank. */
  function guessMapping(rows, tank) {
    const hasHeader = rows.length > 0 && isHeaderRow(rows[0]);
    const header = hasHeader ? rows[0] : [];
    const body = hasHeader ? rows.slice(1) : rows;
    const ncol = Math.max(0, ...rows.map((r) => r.length));
    const used = new Set(); let dateCol = -1;
    const map = [];
    for (let c = 0; c < ncol; c++) {
      const h = header[c] || '';
      const vals = body.map((r) => r[c]).filter((v) => v);
      const dateShare = vals.length ? vals.filter((v) => parseDate(v)).length / vals.length : 0;
      const numShare = vals.length ? vals.filter((v) => parseNum(v).v !== undefined).length / vals.length : 0;
      const n = norm(h);
      let item = { col: c, header: h || `Column ${c + 1}`, kind: 'ignore', key: null };
      if (dateCol < 0 && (/date|day/.test(n) || dateShare >= 0.6)) { item.kind = 'date'; dateCol = c; }
      else if (n) {
        const p = (tank.params || []).find((p) => !used.has('p:' + p.key) && (norm(p.label) === n || p.key === n || (ALIASES[p.key] || []).includes(n)));
        const d = !p && (tank.doses || []).find((d) => !used.has('d:' + d.key) && (norm(d.label) === n || norm(d.label).includes(n) || n.includes(norm(d.label))));
        if (p) { item.kind = 'param'; item.key = p.key; used.add('p:' + p.key); }
        else if (/water ?change|^wc/.test(n) && !used.has('wc')) { item.kind = /%|pct|percent/i.test(h) ? 'wc_pct' : 'wc_gal'; used.add('wc'); }
        else if (/gfo|rowa|phosban|phosguard/.test(n) && !used.has('gfo')) { item.kind = 'gfo'; used.add('gfo'); }
        else if (d) { item.kind = 'dose'; item.key = d.key; used.add('d:' + d.key); }
        else if (/\((ml|g|drops?)\)|dos/i.test(h)) item.kind = 'newdose';
        else if (numShare >= 0.5) item.kind = 'newparam';
        else if (vals.length) item.kind = 'notes';
      } else if (vals.length) item.kind = numShare >= 0.5 ? 'newparam' : 'notes';
      map.push(item);
    }
    return { hasHeader, map };
  }
  /**
   * Convert pasted rows to entries for one tank.
   * Returns {entries, newParams, newDoses, warnings, skipped}. Does not mutate tank.
   */
  function convertRows(rows, mapping, tank) {
    const { hasHeader, map } = mapping;
    const body = hasHeader ? rows.slice(1) : rows;
    const params = clone(tank.params || []), doses = clone(tank.doses || []);
    const newParams = [], newDoses = [], warnings = [];
    const cols = map.map((m) => Object.assign({}, m));
    cols.forEach((m) => {
      if (m.kind === 'newparam') { const key = uniqueKey(cleanLabel(m.header) || 'param', params.map((p) => p.key)); const p = { key, label: cleanLabel(m.header) || key, unit: unitOf(m.header), low: null, high: null, dp: 2 }; params.push(p); newParams.push(p); m.kind = 'param'; m.key = key; }
      if (m.kind === 'newdose') { const key = uniqueKey(cleanLabel(m.header) || 'dose', doses.map((d) => d.key)); const d = { key, label: cleanLabel(m.header) || key, unit: unitOf(m.header) || 'ml' }; doses.push(d); newDoses.push(d); m.kind = 'dose'; m.key = key; }
    });
    const dateCol = cols.find((m) => m.kind === 'date');
    if (!dateCol) warnings.push('No date column selected — every row needs a date.');
    const onUnknownDose = (name, unit) => {
      const label = name.charAt(0).toUpperCase() + name.slice(1);
      const ex = doses.find((d) => norm(d.label) === norm(label)); if (ex) return ex;
      const d = { key: uniqueKey(label, doses.map((x) => x.key)), label, unit: unit === 'drop' ? 'drops' : unit };
      doses.push(d); newDoses.push(d); return d;
    };
    const entries = []; let prevDate = null, skipped = 0;
    body.forEach((r, i) => {
      if (!r.some((c) => c)) return;
      let date = dateCol ? parseDate(r[dateCol.col]) : null;
      if (dateCol && r[dateCol.col] && !date) warnings.push(`Row ${i + 1}: couldn’t read date “${r[dateCol.col]}”.`);
      const inherited = !date;
      if (!date) date = prevDate;
      const e = { tank: tank.id, date, values: {}, doses: {}, events: [], note: '' };
      const notes = [];
      cols.forEach((m) => {
        const raw = r[m.col]; if (raw == null || raw === '') return;
        if (m.kind === 'param' || m.kind === 'dose') {
          const pn = parseNum(raw);
          const label = m.kind === 'param' ? (params.find((p) => p.key === m.key) || {}).label : (doses.find((d) => d.key === m.key) || {}).label;
          if (pn.v !== undefined) { (m.kind === 'param' ? e.values : e.doses)[m.key] = pn.v; if (pn.note) notes.push(`${label} ${pn.note}`); }
          else if (pn.date) {
            const dm = raw.match(/^\d{4}[-/.](\d{1,2})[-/.](\d{1,2})/);
            if (dm && m.kind === 'param') { const a = +dm[1], b = +dm[2]; e.values[m.key] = (a + b) / 2; notes.push(`${label} read as ${a}-${b}`); warnings.push(`Row ${i + 1}: ${label} “${raw}” looks like a range Sheets turned into a date; imported as ${(a + b) / 2}.`); }
            else warnings.push(`Row ${i + 1}: ${label} “${raw}” isn’t a number; skipped.`);
          } else { const c = classifyText(pn.text, doses, onUnknownDose); e.events.push(...c.events); Object.assign(e.doses, c.doses); }
        } else if (m.kind === 'wc_gal' || m.kind === 'wc_pct' || m.kind === 'gfo') {
          const pn = parseNum(raw);
          if (pn.v !== undefined) e.events.push(m.kind === 'gfo' ? { type: 'gfo', grams: pn.v } : { type: 'water_change', [m.kind === 'wc_pct' ? 'percent' : 'gallons']: pn.v });
          else if (pn.text && /^(y|yes|x|✓|true)$/i.test(pn.text)) e.events.push(m.kind === 'gfo' ? { type: 'gfo' } : { type: 'water_change' });
          else if (pn.text) { const c = classifyText(pn.text, doses, onUnknownDose); e.events.push(...c.events); Object.assign(e.doses, c.doses); }
        } else if (m.kind === 'notes') { const c = classifyText(raw, doses, onUnknownDose); e.events.push(...c.events); for (const [k, v] of Object.entries(c.doses)) e.doses[k] = v; }
      });
      e.note = notes.join('; ');
      if (!Object.keys(e.values).length && !Object.keys(e.doses).length && !e.events.length) return;
      if (!date) { skipped++; return; }
      prevDate = date;
      const prev = entries[entries.length - 1];
      const clash = prev && (Object.keys(e.values).some((k) => k in prev.values) || Object.keys(e.doses).some((k) => k in prev.doses));
      if (prev && prev.date === date && (inherited || !clash) && !clash) {
        Object.assign(prev.values, e.values); Object.assign(prev.doses, e.doses); prev.events.push(...e.events);
        if (e.note) prev.note = prev.note ? `${prev.note}; ${e.note}` : e.note;
      } else entries.push(e);
    });
    if (skipped) warnings.push(`${skipped} row${skipped > 1 ? 's' : ''} had data but no date before them and were skipped.`);
    return { entries: entries.map(normalizeEntry), newParams, newDoses, warnings };
  }


  return { SEAWATER, seawaterRef, applyPreset, swing, isReef, normalizeEntry, migrateRodiRow, backfillRows, RODI_LEAD_DAYS, entryWcGallons, wcText, tracksGfo, DAY, MON, DEFAULT_CONFIG, DEFAULT_FILTERS, TANK_PRESETS, makeTank, uniqueKey, slug, clone, parseTable, guessMapping, convertRows, classifyText, parseDate, toMs, msToStr, daysBetween, fmtDate, fmtNum, todayIn, status, evText, filterUsage, filterAlerts, paramAlerts, autoOf, hasAuto, autoRate, autoDaily, autoChanges, autoChecks, autoStatus, doserAlerts, tankOf, rodiOf };
});
