import {normalizeCodex, normalizeClaude, normalizeDeepSeek, indicatorWindow, weeklyWindow, pace, countdown, money, balanceFlow,
    quotaCeiling, seriesWindow, valueWindow, UsageError} from '../extension/model.js';

let passed = 0;
function test(name, run) {
    run();
    passed++;
    print('✓ ' + name);
}
function assert(value) {
    if (!value)
        throw new Error('Assertion failed');
}
function rejects(run) {
    try {
        run();
    } catch (error) {
        assert(error instanceof UsageError);
        return;
    }
    throw new Error('Expected UsageError');
}
const now = Date.parse('2026-09-10T12:00:00Z');
const window = {usedPercent: 12, windowMinutes: 10080, resetsAt: new Date(now + 3.5 * 86400000).toISOString()};
const codex = usage => normalizeCodex([{provider: 'codex', usage}]);
const balance = (total = '12.34', currency = 'USD') => ({currency, total_balance: total, topped_up_balance: total, granted_balance: '0.00'});

test('Claude conserva sus ventanas de sesión, semanal y por modelo', () => {
    const data = normalizeClaude({five_hour: {utilization: 25, resets_at: window.resetsAt},
        seven_day: {utilization: 10, resets_at: window.resetsAt},
        seven_day_sonnet: {utilization: 5, resets_at: null}, seven_day_opus: null});
    assert(data.windows.length === 3);
    assert(data.windows.find(item => item.id === 'five_hour').remaining === 75);
    assert(data.windows.find(item => item.id === 'five_hour').windowMinutes === 300);
    assert(weeklyWindow(data).remaining === 90);
    assert(data.windows[2].title === 'Semanal · Sonnet' && data.windows[2].resetsAt === null);
});
test('Claude muestra Fable desde limits aunque no sea el límite activo', () => {
    const data = normalizeClaude({seven_day: {utilization: 57, resets_at: window.resetsAt},
        five_hour: {utilization: 100, resets_at: window.resetsAt},
        limits: [{kind: 'weekly_scoped', group: 'weekly', percent: 97,
            resets_at: window.resetsAt, scope: {model: {id: null, display_name: 'Fable'}, surface: null}, is_active: false}]});
    const fable = data.windows.find(item => item.title === 'Semanal · Fable');
    assert(fable?.remaining === 3 && fable.usedPercent === 97);
    assert(fable.windowMinutes === 10080 && fable.resetsAt === Date.parse(window.resetsAt));
    assert(weeklyWindow(data).remaining === 43 && data.windows.length === 3);
});
test('Los límites por modelo no duplican cuotas antiguas ni se convierten en la semanal general', () => {
    const limit = {kind: 'weekly_scoped', percent: 0, scope: {model: {display_name: 'Sonnet'}}};
    const data = normalizeClaude({seven_day: null, seven_day_sonnet: {utilization: 0},
        limits: [limit, {kind: 'session', percent: 100}, {kind: 'weekly_all', percent: 57},
            {kind: 'weekly_scoped', percent: 20, scope: null}]});
    assert(data.windows.length === 1 && data.windows[0].remaining === 100);
    assert(weeklyWindow(data) === null);
    const scopedOnly = normalizeClaude({seven_day: null, limits: [limit]});
    assert(scopedOnly.windows.length === 1 && weeklyWindow(scopedOnly) === null);
});
test('Fable valida el consumo y distingue cero restante de cuota ausente', () => {
    const scoped = percent => normalizeClaude({seven_day: null,
        limits: [{kind: 'weekly_scoped', percent, scope: {model: {display_name: 'Fable'}}}]});
    assert(scoped(0).windows[0].remaining === 100);
    assert(scoped(120).windows[0].remaining === 0);
    assert(scoped(97).windows[0].resetsAt === null);
    for (const percent of [null, '97', -1, NaN, Infinity])
        rejects(() => scoped(percent));
    assert(normalizeClaude({seven_day: null, limits: null}).windows.length === 0);
});
test('Claude distingue cuota ausente de cero y rechaza porcentajes inválidos', () => {
    const data = normalizeClaude({five_hour: {utilization: 0, resets_at: null}, seven_day: null});
    assert(data.windows[0].remaining === 100 && weeklyWindow(data) === null);
    assert(normalizeClaude({five_hour: null, seven_day: null}).windows.length === 0);
    for (const utilization of [null, '25', -1, NaN, Infinity])
        rejects(() => normalizeClaude({seven_day: {utilization}}));
    assert(weeklyWindow(normalizeClaude({five_hour: null, seven_day_sonnet: {utilization: 5}})) === null);
    rejects(() => normalizeClaude(null));
    rejects(() => normalizeClaude({error: {type: 'authentication_error'}}));
    assert(normalizeClaude({seven_day: {utilization: 120}}).windows[0].remaining === 0);
});

test('La ventana principal ausente no se convierte en cuota cero', () => {
    const data = codex({primary: null, secondary: window});
    assert(data.windows.length === 1 && data.windows[0].remaining === 88);
    assert(indicatorWindow(data).id === 'secondary');
});
test('Las ventanas Spark no se muestran ni sustituyen la semanal', () => {
    const data = codex({secondary: window, extraRateWindows: [{title: 'Codex Spark 5-hour', window: {...window, usedPercent: 0, windowMinutes: 300}}]});
    assert(data.windows.length === 1 && data.windows[0].id === 'secondary');
    const onlySpark = codex({primary: {...window, windowMinutes: 300}, extraRateWindows: [{title: 'Spark Weekly', window}]});
    assert(onlySpark.windows.length === 0 && indicatorWindow(onlySpark) === null);
});
test('Ritmo semanal a mitad de ventana', () => {
    const rhythm = pace(weeklyWindow(codex({secondary: window})), now);
    assert(rhythm.idealRemaining === 50 && rhythm.delta === 38 && rhythm.status === 'good');
});
test('Ritmo adelantado, fechas anteriores a la ventana y reinicio vencido', () => {
    const quota = weeklyWindow(codex({secondary: {...window, usedPercent: 80}}));
    assert(pace(quota, now).status === 'warning');
    assert(pace(quota, now - 10 * 86400000).idealRemaining === 100);
    assert(pace(quota, quota.resetsAt) === null);
    assert(countdown(quota.resetsAt, quota.resetsAt) === 'Pendiente de actualizar');
});
test('Los datos inválidos no se muestran como saldo o consumo cero', () => {
    rejects(() => codex({secondary: {...window, usedPercent: null}}));
    rejects(() => codex({secondary: {...window, usedPercent: -1}}));
    rejects(() => normalizeCodex([{provider: 'codex', error: {code: 1}}]));
    rejects(() => normalizeDeepSeek({is_available: true, balance_infos: [balance('')]}));
    rejects(() => normalizeDeepSeek({is_available: true, balance_infos: []}));
    rejects(() => normalizeDeepSeek({is_available: true, balance_infos: [balance('1', '<USD>')]}));
});
test('Porcentaje válido sin fecha conserva la cuota sin inventar reinicio', () => {
    const quota = codex({secondary: {...window, resetsAt: null}}).windows[0];
    assert(quota.remaining === 88 && quota.resetsAt === null);
    assert(pace(quota, now) === null);
});
test('Cuota sobrepasada muestra cero restante', () => {
    assert(codex({secondary: {...window, usedPercent: 120}}).windows[0].remaining === 0);
});
test('Saldo cero y cuenta sin disponibilidad', () => {
    const data = normalizeDeepSeek({is_available: false, balance_infos: [balance('0.00')]});
    assert(!data.available && data.balances[0].total === 0);
});
test('Se conservan monedas distintas, saldos negativos y promocionales', () => {
    const data = normalizeDeepSeek({is_available: true, balance_infos: [balance('12.34'), {...balance('-0.01', 'CNY'), granted_balance: '1.25'}]});
    assert(data.balances.length === 2 && data.balances[1].currency === 'CNY');
    assert(data.balances[1].total === -0.01 && data.balances[1].promotional === 1.25);
    assert(money(0.001, 'USD').includes('0,001'));
});
test('Las cuentas atrás redondean sin mostrar tiempos negativos', () => {
    assert(countdown(now + 86400000 + 7200000, now) === '1 d 2 h');
    assert(countdown(now + 1, now) === '1 min');
});
test('El gasto se estima con las bajadas de saldo y separa las recargas', () => {
    const samples = [
        {time: now - 300000, currency: 'USD', total: 10},
        {time: now - 240000, currency: 'USD', total: 8.5},
        {time: now - 180000, currency: 'USD', total: 12},
        {time: now - 120000, currency: 'USD', total: 11.25},
        {time: now - 60000, currency: 'USD', total: 9.75},
    ];
    const flow = balanceFlow(samples, now - 86400000);
    assert(Math.abs(flow.spent - 3.75) < 1e-9 && Math.abs(flow.added - 3.5) < 1e-9);
    assert(flow.since === samples[0].time && flow.samples === 5);
    const partial = balanceFlow(samples, now - 150000);
    assert(Math.abs(partial.spent - 1.5) < 1e-9 && partial.added === 0);
    const single = balanceFlow([samples[0]], 0);
    assert(single.spent === null && single.added === null);
    assert(balanceFlow([], 0).since === null);
});
test('La escala vertical parte del cero y se ajusta a los datos', () => {
    assert(quotaCeiling(22) === 25 && quotaCeiling(96) === 100 && quotaCeiling(3) === 10);
    const window = valueWindow([4.55, 2.51, 3.1], 0);
    assert(window.minimum === 0 && window.maximum > 4.55 && window.maximum < 5);
});
test('La ventana del historial empieza en la primera muestra disponible', () => {
    const now = Date.parse('2026-09-13T22:00:00Z');
    const day = 86400000;
    const period = now - 7 * day;
    const points = [{time: now - day, value: 1}, {time: now, value: 2}];
    const window = seriesWindow(points, period, now);
    assert(window.start === now - day - 600000 && window.end === now);
    assert(seriesWindow([], period, now).start === period);
});
print(passed + ' pruebas de datos correctas.');
