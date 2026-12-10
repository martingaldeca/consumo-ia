import {ALL_TIME, normalizeActivity, normalizeResetCredits, paceColor, periodStart, resetCredits, tokenPeriod, tokenTotals} from '../extension/model.js';

let passed = 0;
function assert(value) {
    if (!value)
        throw new Error('Assertion failed');
}
function test(name, run) {
    run();
    passed++;
    print('✓ ' + name);
}
const now = Date.parse('2026-09-11T14:00:00Z');
const window = delta => ({remaining: 50 + delta, windowMinutes: 10080, resetsAt: now + 3.5 * 86400000});
test('La barra interpola rojo, ámbar y verde en los umbrales del ritmo', () => {
    assert(paceColor(window(-8), now).join() === '251,113,133');
    assert(paceColor(window(0), now).join() === '251,191,36');
    assert(paceColor(window(9), now).join() === '74,222,128');
    assert(paceColor(window(2.5), now).join() === '163,207,82');
});
test('Cuota agotada roja y fecha no disponible cian', () => {
    assert(paceColor({...window(0), remaining: 0}, now).join() === '251,113,133');
    assert(paceColor({...window(0), resetsAt: null}, now).join() === '91,220,250');
});
test('Las estadísticas descartan valores inválidos y no duplican días', () => {
    const data = normalizeActivity({summary: {lifetimeTokens: 1200, peakDailyTokens: null}, dailyUsageBuckets: [
        {startDate: '2026-09-11', tokens: 0},
        {startDate: '2026-09-10', tokens: 30},
        {startDate: '2026-09-10', tokens: 40},
        {startDate: '2026-02-30', tokens: 99},
        {startDate: '2026-09-09', tokens: -1},
    ], threadUsage: {private: 'ignored'}});
    assert(data.daily.length === 2 && data.daily[0].tokens === 40);
    assert(data.summary.lifetimeTokens === 1200 && data.summary.peakDailyTokens === null);
    assert(!Object.hasOwn(data, 'threadUsage'));
});
test('Distingue un cero publicado de un período sin datos', () => {
    const data = normalizeActivity({dailyUsageBuckets: [{startDate: '2026-09-11', tokens: 0}]});
    assert(tokenPeriod(data, 1, now).total === 0);
    assert(tokenPeriod(data, 1, now - 86400000).total === null);
    assert(tokenPeriod(data, 7, now).observedDays === 1);
});
test('Un escaneo local completo muestra ceros sin inventar datos de la cuenta', () => {
    const data = {localScanThrough: '2026-09-11', summary: {lifetimeTokens: 120},
        daily: [{date: '2026-08-01', tokens: 120}]};
    const period = tokenPeriod(data, 7, now);
    assert(period.total === 0 && period.daily.length === 7 && period.observedDays === 7);
    const totals = tokenTotals(data, now);
    assert(totals.today === 0 && totals.week === 0 && totals.month === 0 && totals.lifetime === 120);
    assert(tokenPeriod(data, 1, now + 86400000).total === null);
    assert(tokenPeriod(null, 7, now).total === null);
});
test('Los períodos usan días UTC y excluyen datos fuera del intervalo', () => {
    assert(periodStart(7, now) === Date.parse('2026-09-05T00:00:00Z'));
    const data = normalizeActivity({dailyUsageBuckets: [
        {startDate: '2026-09-04', tokens: 1000},
        {startDate: '2026-09-05', tokens: 5},
        {startDate: '2026-09-11', tokens: 11},
        {startDate: '2026-09-12', tokens: 1000},
    ]});
    assert(tokenPeriod(data, 7, now).total === 16);
});
test('Los totales de tokens muestran cada período y el acumulado', () => {
    const data = normalizeActivity({summary: {lifetimeTokens: 11000000000}, dailyUsageBuckets: [
        {startDate: '2026-09-11', tokens: 11},
        {startDate: '2026-09-08', tokens: 4},
        {startDate: '2026-08-01', tokens: 1000},
    ]});
    const totals = tokenTotals(data, now);
    assert(totals.today === 11 && totals.week === 15 && totals.month === 15 && totals.lifetime === 11000000000);
    const empty = tokenTotals(normalizeActivity({}), now);
    assert(empty.today === null && empty.lifetime === null);
});
test('Total usa el acumulado aunque el desglose diario sea parcial', () => {
    const data = normalizeActivity({summary: {lifetimeTokens: 5000}, dailyUsageBuckets: [
        {startDate: '2026-08-01', tokens: 1000},
        {startDate: '2026-09-11', tokens: 11},
        {startDate: '2026-09-12', tokens: 999},
    ]});
    const period = tokenPeriod(data, ALL_TIME, now);
    assert(periodStart(ALL_TIME, now) === 0);
    assert(period.total === 5000 && period.daily.length === 2);
    assert(period.start === Date.parse('2026-08-01T00:00:00Z'));
    assert(period.expectedDays === 42 && period.observedDays === 2);
});
test('Total suma el historial disponible si no existe acumulado', () => {
    const data = normalizeActivity({dailyUsageBuckets: [
        {startDate: '2025-01-01', tokens: 1000}, {startDate: '2026-09-11', tokens: 11},
    ]});
    assert(tokenPeriod(data, ALL_TIME, now).total === 1011);
    assert(tokenTotals(data, now).lifetime === 1011);
    assert(tokenPeriod(null, ALL_TIME, now).total === null);
    assert(tokenPeriod(normalizeActivity({summary: {lifetimeTokens: 0}}), ALL_TIME, now).total === 0);
});
test('Total local rellena ceros desde el primer registro y respeta el último escaneo', () => {
    const data = {localScanThrough: '2026-09-10', summary: {lifetimeTokens: 120},
        daily: [{date: '2026-08-01', tokens: 120}]};
    const period = tokenPeriod(data, ALL_TIME, now);
    assert(period.total === 120 && period.daily.length === 41 && period.expectedDays === 42);
    assert(period.daily.at(-1).date === '2026-09-10' && period.daily.at(-1).tokens === 0);
    const empty = tokenPeriod({localScanThrough: '2026-09-11', summary: {lifetimeTokens: 0}, daily: []}, ALL_TIME, now);
    assert(empty.total === 0 && empty.daily.length === 1 && empty.expectedDays === 1);
});
test('Los reinicios de límite de Codex se ordenan por caducidad y descartan los usados o caducados', () => {
    const seconds = time => Math.floor(time / 1000);
    const data = normalizeResetCredits({rateLimitResetCredits: {availableCount: 3, credits: [
        {id: 'secreto-b', status: 'available', grantedAt: seconds(now - 86400000), expiresAt: seconds(now + 6 * 86400000)},
        {id: 'secreto-a', status: 'available', grantedAt: seconds(now - 2 * 86400000), expiresAt: seconds(now + 3600000)},
        {id: 'secreto-c', status: 'consumed', grantedAt: seconds(now), expiresAt: seconds(now + 86400000)},
        {id: 'secreto-d', status: 'available', grantedAt: null, expiresAt: null},
    ]}});
    assert(data.available === 3 && data.credits.length === 3 && !JSON.stringify(data).includes('secreto'));
    assert(data.credits[0].expiresAt === seconds(now + 3600000) * 1000 && data.credits[2].expiresAt === null);
    assert(resetCredits(data, now).count === 3);
    const later = resetCredits(data, now + 2 * 3600000);
    assert(later.count === 2 && later.credits[0].expiresAt === seconds(now + 6 * 86400000) * 1000);
});
test('Sin detalle de reinicios se conserva el recuento y sin el campo no se inventa un cero', () => {
    assert(resetCredits(normalizeResetCredits({rateLimitResetCredits: {availableCount: 2}}), now).count === 2);
    assert(resetCredits(normalizeResetCredits({rateLimitResetCredits: {availableCount: 0, credits: []}}), now).count === 0);
    assert(normalizeResetCredits({rateLimits: {}}) === null && resetCredits(null, now) === null);
});
print(passed + ' pruebas de actividad correctas.');
