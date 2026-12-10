import GLib from 'gi://GLib';
import {addMetricPoints, studioTokenTotals} from '../extension/google-usage.js';
import {billingQuery, parseStudioSpend, prepaidHistory, prepaidReading, savePrepaidReading, readStudioSnapshot, studioSpendUrl} from '../extension/google-studio.js';

function assert(value) {
    if (!value)
        throw new Error('Assertion failed');
}
function rejects(run, code) {
    try { run(); } catch (error) { assert(error.code === code); return; }
    throw new Error('Se esperaba un error: ' + code);
}

const project = 'example-project';
const table = 'example-export.billing.gcp_billing_export_v1_ABC_DEF';
const argv = billingQuery({project, table});
assert(argv.includes('--project_id=example-export') && argv.includes('--parameter=studio_project:STRING:' + project));
assert(argv.at(-1).includes('project.id = @studio_project') && argv.at(-1).includes('AEFD-7695-64FA'));
assert(studioSpendUrl(project).endsWith('project=' + project));
assert(studioSpendUrl('invalid/path') === null);
rejects(() => billingQuery({project: '', table}), 'studioProject');
for (const invalid of ['', table + '.other', table + '` --', 'example-export.data.other'])
    rejects(() => billingQuery({project, table: invalid}), 'studioTable');
const parse = data => parseStudioSpend(JSON.stringify(data));
const [amount] = parse([{currency: 'EUR', monthlyCost: '0', cost: '12.30', credits: '-1.10'}]);
assert(amount.monthlyCost === 0 && Math.abs(amount.net - 11.2) < 1e-8);
assert(parse([]).length === 0);
for (const invalid of [{}, [null], [{currency: 'USD', monthlyCost: null, cost: '', credits: '0'}]])
    rejects(() => parse(invalid), 'invalid');
print('✓ Google AI Studio valida la configuración y distingue importes, créditos, ceros y ausencia de filas.');

const config = {project, table, account: 'reader@example.com'};
const snapshot = JSON.stringify({...config, balances: [amount], time: 1000, source: 'capture'});
assert(readStudioSnapshot(snapshot, config).balances[0].monthlyCost === 0);
for (const key of ['project', 'account', 'table'])
    assert(readStudioSnapshot(snapshot, {...config, [key]: 'other'}) === null);
assert(readStudioSnapshot('{', config) === null);

const date = '2026-04-04';
const dayPoint = count => ({interval: {startTime: date + 'T00:00:00Z', endTime: '2026-04-05T00:00:00Z'},
    value: {int64Value: count}});
const collected = new Map();
addMetricPoints(collected, [{points: [dayPoint('17')]}]);
addMetricPoints(collected, [{points: [dayPoint('0')]}]);
assert(collected.get(date) === 17);
rejects(() => addMetricPoints(new Map(), [{points: [dayPoint('')]}]), 'invalid');
rejects(() => addMetricPoints(new Map(), [{points: [{...dayPoint('1'), interval: {}}]}]), 'invalid');
const data = studioTokenTotals(collected, [new Map([[date, 3]]), new Map([['2026-04-05', 0]])]);
assert(data.summary.lifetimeTokens === 20 && data.daily[0].input === 3 && data.daily[0].output === 17);
assert(data.daily[1].input === 0 && data.daily[1].output === null);
assert(studioTokenTotals(new Map(), []).summary.lifetimeTokens === null);
const reading = {...config, date: date + 'T12:05:00Z', amount: '0.00', currency: 'EUR'};
assert(prepaidReading(reading, config).amount === 0);
assert(prepaidReading({...reading, amount: '-1.25'}, config).amount === -1.25);
for (const key of ['project', 'account', 'amount', 'currency', 'date'])
    assert(prepaidReading({...reading, [key]: '?'}, config) === null);
print('✓ Métricas UTC, acumulado de entrada y salida, ceros y aislamiento del prepago.');

const savedSettings = new Map([
    ['studio-prepay', new GLib.Variant('a{ss}', reading)],
    ['studio-prepay-history', new GLib.Variant('a{sa(xds)}', {})],
]);
const settings = {get_value: key => savedSettings.get(key), set_value: (key, value) => savedSettings.set(key, value)};
const later = {...reading, date: '2026-04-06T09:00:00Z', amount: '15.20'};
assert(prepaidHistory(settings, config).length === 1);
assert(savePrepaidReading(settings, later));
assert(savePrepaidReading(settings, later));
assert(prepaidHistory(settings, config).map(p => p.amount).join() === '0,15.2');
assert(savePrepaidReading(settings, {...later, currency: 'USD', amount: '-1'}));
assert(prepaidHistory(settings, config).map(p => p.currency).join() === 'EUR,EUR,USD');
assert(savePrepaidReading(settings, {...later, account: 'other@example.com'}));
assert(prepaidHistory(settings, config).length === 3);
assert(prepaidHistory(settings, {...config, project: 'second-project'}).length === 0);
print('✓ El histórico conserva la lectura anterior, elimina duplicados y aísla cuentas, proyectos y monedas.');
