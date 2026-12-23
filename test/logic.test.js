const test = require('node:test');
const assert = require('node:assert');
const L = require('../lib/logic.js');

const reef = Object.assign(L.makeTank('Reef', 'reef', []), { volume: 75 });
const config = { tanks: [reef], rodi: Object.assign({}, L.DEFAULT_CONFIG.rodi) };
const base = (over = {}) => ({ config, entries: [], rodiLogs: [], today: '2026-11-05', ...over });

test('time-based filter goes warn then crit', () => {
  const f = { name: 'Sediment', installed: '2026-06-01', lifeDays: 180, basis: 'feed' };
  assert.equal(L.filterUsage(base(), f).st, 'warn');           // 157/180 days = 87%
  assert.equal(L.filterUsage(base({ today: '2026-12-01' }), f).st, 'crit');
  assert.equal(L.filterUsage(base({ today: '2026-07-01' }), f).st, 'ok');
});

test('usage = RODI made since install (logged + estimated); feed adds waste ratio', () => {
  const f = { name: 'Carbon', installed: '2026-10-26', lifeGallons: 100, basis: 'feed' };
  const rodiLogs = [
    { date: '2026-10-30', source: 'history', gallons: 10 },
    { date: '2026-10-01', source: 'history', gallons: 99 }, // before install
    { date: '2026-11-01', source: 'manual', gallons: 6 },
    { date: '2026-11-03', source: 'manual', tdsOut: 0 },
    { date: '2026-11-09', source: 'manual', gallons: 50 }, // after today
  ];
  const u = L.filterUsage(base({ rodiLogs }), f);
  assert.deepEqual(u.breakdown, { logged: 6, estimated: 10 });
  assert.equal(u.gal, 64); // 16 * (1 + 3)
  assert.equal(u.st, 'ok');
});

test('top-off backfill: weekly rows, last one shorter', () => {
  const rows = L.backfillRows('2026-10-01', '2026-10-16', 0.7);
  assert.deepEqual(rows.map((r) => [r.date, r.coversTo, r.gallons]), [['2026-10-01', '2026-10-07', 4.9], ['2026-10-08', '2026-10-14', 4.9], ['2026-10-15', '2026-10-16', 1.4]]);
  assert.ok(rows.every((r) => r.source === 'history' && r.backfill));
  assert.equal(L.migrateRodiRow(rows[0]), rows[0]);
});

test('older RODI rows migrate to production rows', () => {
  const auto = { date: '2026-11-01', kind: 'water_change', source: 'auto', entryId: 'x', tank: 'reef', gallons: 10, note: 'Reef water change' };
  assert.deepEqual(L.migrateRodiRow(auto), { date: '2026-10-30', gallons: 10, source: 'history', note: 'Estimated: made for the 2026-11-01 water change' });
  assert.deepEqual(L.migrateRodiRow({ date: '2026-11-02', kind: 'topoff', source: 'manual', gallons: 5 }), { date: '2026-11-02', source: 'manual', gallons: 5 });
  assert.deepEqual(L.migrateRodiRow({ date: '2026-11-02', tdsOut: 0 }), { date: '2026-11-02', tdsOut: 0, source: 'manual' });
  const cur = { date: '2026-11-02', gallons: 5, source: 'manual' };
  assert.equal(L.migrateRodiRow(cur), cur); // unchanged rows are returned as-is
  const once = L.migrateRodiRow(auto);
  assert.equal(L.migrateRodiRow(once), once); // idempotent
});

test('normalizeEntry moves water change / Rowaphos events into fields', () => {
  const e = L.normalizeEntry({ tank: 'reef', date: '2026-06-10', values: {}, doses: {}, events: [
    { type: 'water_change', gallons: 10 }, { type: 'rowaphos', grams: 75 }, { type: 'note', text: 'Levelled the reactor' }] });
  assert.deepEqual(e.waterChange, { gallons: 10 });
  assert.deepEqual(e.gfo, { grams: 75 });
  assert.deepEqual(e.events, [{ type: 'note', text: 'Levelled the reactor' }]);
  assert.deepEqual(L.normalizeEntry(e), e); // idempotent
});

test('DI: crit above the TDS limit, warn at half of it', () => {
  const f = { name: 'DI', installed: '2026-10-20', tdsCheck: true, basis: 'product' };
  assert.equal(L.filterUsage(base({ rodiLogs: [{ date: '2026-11-01', tdsOut: 0 }] }), f).st, 'ok');
  assert.equal(L.filterUsage(base({ rodiLogs: [{ date: '2026-11-01', tdsOut: 0.5 }] }), f).st, 'warn');
  assert.equal(L.filterUsage(base({ rodiLogs: [{ date: '2026-11-01', tdsOut: 2 }] }), f).st, 'crit');
  // the latest reading wins
  assert.equal(L.filterUsage(base({ rodiLogs: [{ date: '2026-11-02', tdsOut: 0 }, { date: '2026-11-01', tdsOut: 2 }] }), f).st, 'ok');
});

test('TDS-checked stage warns when readings go stale', () => {
  const f = { name: 'DI', installed: '2026-03-06', tdsCheck: true, basis: 'product' };
  // no reading since install
  let u = L.filterUsage(base(), f);
  assert.equal(u.st, 'warn');
  assert.deepEqual(u.tdsStale, { days: 244, last: null });
  let a = L.filterAlerts(base(), [f])[0];
  assert.equal(a.title, 'DI: TDS check due');
  assert.match(a.detail, /no TDS reading since install \(244 days\)/);
  // a reading 20 days ago is fine; 40 days ago is stale
  assert.equal(L.filterUsage(base({ rodiLogs: [{ date: '2026-10-16', tdsOut: 0 }] }), f).st, 'ok');
  u = L.filterUsage(base({ rodiLogs: [{ date: '2026-09-26', tdsOut: 0 }] }), f);
  assert.deepEqual(u.tdsStale, { days: 40, last: '2026-09-26' });
  // a new stage gets the grace period from its install date; 0 turns reminders off
  assert.equal(L.filterUsage(base(), { ...f, installed: '2026-10-20' }).st, 'ok');
  const off = { ...config, rodi: { ...config.rodi, tdsStaleDays: 0 } };
  assert.equal(L.filterUsage(base({ config: off }), f).st, 'ok');
});

test('param alerts use the latest reading only', () => {
  const entries = [
    { tank: 'reef', date: '2026-11-01', values: { po4: 0.3 } },
    { tank: 'reef', date: '2026-11-04', values: { po4: 0.08 } },
    { tank: 'reef', date: '2026-11-04', values: { mg: 1100 } },
  ];
  const a = L.paramAlerts(base({ entries }), 'reef');
  assert.equal(a.length, 1);
  assert.match(a[0].title, /Magnesium below/);
});

test('paste from Google Sheets: header mapping, events in value columns, inherited dates', () => {
  const tsv = [
    '\tCalcium\tPhosphate \tdKH\tESV B-Ionic Mg dosing (ml)',
    '2026/09/28\t\t\t8\t60',
    '\t\t92g Rowas\t\t',
    '\t\t10 gallon Water change\t\t',
    '2026-06-07\t450\t0.75\t10\t',
  ].join('\n');
  const t = L.makeTank('Reef', 'reef', []);
  const rows = L.parseTable(tsv);
  const m = L.guessMapping(rows, t);
  assert.deepEqual(m.map.map((x) => x.kind + (x.key ? ':' + x.key : '')), ['date', 'param:ca', 'param:po4', 'param:alk', 'newdose']);
  const r = L.convertRows(rows, m, t);
  assert.equal(r.entries.length, 2);
  assert.deepEqual(r.entries[0].gfo, { grams: 92 });
  assert.deepEqual(r.entries[0].waterChange, { gallons: 10 });
  assert.deepEqual(r.entries[0].events, []);
  assert.equal(r.newDoses[0].unit, 'ml');
  assert.equal(r.entries[0].doses[r.newDoses[0].key], 60);
});

test('notes column: % water change and "added Xg of" doses (auto-created)', () => {
  const csv = 'Date,pH,KH,Notes\n2023-10-28,8.5,10,"40% water change, added 22g of lake salt and added 10g of buffer"\n2023-10-29,8.4,9,Added 15g of buffer';
  const t = L.makeTank('Cichlid', 'african_cichlid', []);
  const rows = L.parseTable(csv);
  const r = L.convertRows(rows, L.guessMapping(rows, t), t);
  assert.deepEqual(r.newDoses.map((d) => d.label), ['Lake salt', 'Buffer']);
  assert.deepEqual(r.entries[0].waterChange, { percent: 40 });
  assert.deepEqual(r.entries[0].doses, { lake_salt: 22, buffer: 10 });
  assert.deepEqual(r.entries[1].doses, { buffer: 15 });
});

test('ranges and Sheets-mangled ranges', () => {
  const t = L.makeTank('Reef', 'reef', []);
  const rows = L.parseTable('Date\tNitrate\n2026-06-07\t10-15\n2026-06-08\t2026-10-15');
  const r = L.convertRows(rows, L.guessMapping(rows, t), t);
  assert.equal(r.entries[0].values.no3, 12.5);
  assert.equal(r.entries[1].values.no3, 12.5);
  assert.equal(r.warnings.length, 1);
});

test('dates in several formats', () => {
  assert.equal(L.parseDate('2026/3/7'), '2026-03-07');
  assert.equal(L.parseDate('11/05/2026'), '2026-11-05');
  assert.equal(L.parseDate('25/10/2026'), '2026-10-25');
  assert.equal(L.parseDate('Nov 5, 2026'), '2026-11-05');
  assert.equal(L.parseDate('hello'), null);
});

test('dedicated water change / GFO columns', () => {
  const t = L.makeTank('Reef', 'reef', []);
  const rows = L.parseTable('Date\tWater change (gal)\tGFO (g)\n2026-11-01\t10\t\n2026-11-02\t\t60');
  const m = L.guessMapping(rows, t);
  assert.deepEqual(m.map.map((x) => x.kind), ['date', 'wc_gal', 'gfo']);
  const r = L.convertRows(rows, m, t);
  assert.deepEqual(r.entries.map((e) => [e.waterChange, e.gfo]), [[{ gallons: 10 }, undefined], [undefined, { grams: 60 }]]);
});

test('seawater reference: reef tanks only, matching unit', () => {
  const t = L.makeTank('Reef', 'reef', []), alk = t.params.find((p) => p.key === 'alk');
  assert.deepEqual(L.seawaterRef(t, alk), { low: 6.4, high: 7.5 });
  assert.equal(L.seawaterRef(t, { ...alk, unit: 'meq/L' }), null);
  assert.equal(L.seawaterRef(L.makeTank('FW', 'freshwater', []), { key: 'no3', unit: 'ppm' }), null);
  assert.ok(L.seawaterRef(L.makeTank('Frags', 'reef_sps', []), alk));
  assert.equal(L.tracksGfo(L.makeTank('Frags', 'reef_sps', [])), true);
});

test('applyPreset updates matching targets only and reports changes', () => {
  const t = L.makeTank('Reef', 'reef', []);
  t.params.push({ key: 'k', label: 'Potassium', unit: 'ppm', low: 380, high: 420, dp: 0 });
  t.params.find((p) => p.key === 'mg').unit = 'meq/L'; // different unit: left alone
  const ch = L.applyPreset(t, 'reef_sps');
  assert.equal(t.kind, 'reef_sps');
  assert.deepEqual(t.params.find((p) => p.key === 'alk'), { key: 'alk', label: 'Alkalinity', unit: 'dKH', dp: 1, maxDaily: 1, low: 7, high: 9 });
  assert.deepEqual(t.params.find((p) => p.key === 'k'), { key: 'k', label: 'Potassium', unit: 'ppm', low: 380, high: 420, dp: 0 });
  assert.equal(t.params.find((p) => p.key === 'mg').low, 1250);
  assert.ok(ch.some((c) => c.key === 'alk' && c.from[0] === 8 && c.to[0] === 7));
  assert.ok(!ch.some((c) => c.key === 'mg' || c.key === 'k'));
});

test('swing alert: fast alk change between close readings', () => {
  const mk = (date, alk) => ({ tank: 'reef', date, values: { alk } });
  const swings = (entries) => L.paramAlerts(base({ entries }), 'reef').filter((a) => a.kind === 'swing');
  assert.equal(swings([mk('2026-11-01', 8.5), mk('2026-11-02', 9.8)]).length, 1); // +1.3 in a day
  assert.match(swings([mk('2026-11-01', 9.8), mk('2026-11-02', 8.5)])[0].title, /Alkalinity swung -1\.3 dKH/);
  assert.equal(swings([mk('2026-11-01', 8.5), mk('2026-11-03', 9.8)]).length, 0); // 0.65/day
  assert.equal(swings([mk('2026-10-01', 8.0), mk('2026-10-20', 10)]).length, 0); // too far apart to compare
});

const pump = (auto) => ({ key: 'np', label: 'NP', unit: 'ml', auto });
test('auto dosing: daily amounts follow rate changes and pauses', () => {
  const d = pump({ rates: [{ from: '2026-12-30', perDay: 0 }, { from: '2026-12-22', perDay: 1.2 }, { from: '2026-12-25', perDay: 1.5 }] });
  assert.equal(L.autoRate(d, '2026-12-21'), 0);
  assert.equal(L.autoRate(d, '2026-12-22'), 1.2);
  assert.equal(L.autoRate(d, '2026-12-25'), 1.5);
  const days = L.autoDaily(d, '2026-01-01', '2027-01-05');
  assert.equal(days.length, 8);
  assert.equal(days[0].date, '2026-12-22');
  assert.match(L.autoChanges(d)[1].text, /1\.2 → 1\.5 ml\/day/);
  assert.match(L.autoChanges(d)[2].text, /paused/);
  assert.equal(L.autoStatus({ key: 'x', label: 'X', unit: 'ml' }, '2026-12-23'), null);
});
test('auto dosing: weighed container without an empty weight still checks delivery', () => {
  const rates = [{ from: '2026-12-22', perDay: 1.2 }];
  const at = (before, date = '2027-01-12') => pump({ rates, checks: [{ date, before }, { date: '2026-12-23', before: 520 }] });
  let s = L.autoStatus(at(496), '2027-01-12'); // 20 days x 1.2 = 24 g
  assert.ok(Math.abs(s.cmp.expected - 24) < 1e-9);
  assert.equal(s.cmp.delivered, 24); assert.equal(s.cmp.off, false);
  assert.equal(s.remaining, null); assert.equal(s.needsEmpty, true);
  assert.equal(L.autoStatus(at(501), '2027-01-12').cmp.off, true);
  assert.equal(L.autoStatus(at(515, '2026-12-26'), '2026-12-26').cmp.off, false); // too soon
});
test('auto dosing: container forecast, low, empty, calibration alerts', () => {
  const t = L.makeTank('Reef', 'reef', []);
  t.doses = [pump({ rates: [{ from: '2026-12-22', perDay: 2 }], emptyLevel: 20, checks: [{ date: '2026-12-23', before: 30, after: 60, calibrated: true }] })];
  const al = (today) => L.doserAlerts({ config: { tanks: [t] }, entries: [], rodiLogs: [], today }, t.id);
  const s = L.autoStatus(t.doses[0], '2026-12-28');
  assert.equal(s.remaining, 30); assert.equal(s.daysLeft, 15); assert.equal(s.emptyOn, '2027-01-12');
  assert.equal(al('2026-12-28').length, 0);
  assert.match(al('2027-01-05')[0].title, /running low/);
  assert.equal(al('2027-01-12')[0].lvl, 'crit');
  assert.ok(al('2027-03-23').some((a) => /calibration due/.test(a.title)));
  t.doses[0].auto.rates.push({ from: '2027-01-01', perDay: 0 });
  assert.equal(al('2027-03-23').length, 0); // paused
});
test('auto dosing: top-up and calibration reset the comparison', () => {
  const d = pump({ rates: [{ from: '2026-01-01', perDay: 1 }], checks: [
    { date: '2026-01-01', before: 100 }, { date: '2026-01-21', before: 60, after: 110, calibrated: true }, { date: '2026-01-31', before: 100 }] });
  const c = L.autoChecks(d);
  assert.equal(c[1].cmp.off, true); assert.equal(c[1].cmp.delivered, 40);
  assert.equal(c[2].cmp.delivered, 10); assert.equal(c[2].cmp.off, false);
  assert.equal(L.autoStatus(d, '2026-01-22').cmp, null);
});
