import GLib from 'gi://GLib';
import {prepaidHistory, prepaidReading, saveStudioConfig, prepaidNotice, studioSpendNotice, readStudioSnapshot} from '../extension/google-studio.js';
import {studioBridgeRequest} from '../extension/studio-bridge.js';

function assert(value) { if (!value) throw new Error('Assertion failed'); }
const day = Date.parse('2026-12-11T08:00:00Z');
const config = {project: 'example-project', account: 'example@example.com', table: ''};
const billing = 'ABC123-DEF456-012ABC';
const bound = {...config, billing};
const old = {...config, amount: '38.96', currency: 'EUR', date: '2026-12-10T12:46:09+01:00'};
const dict = value => new GLib.Variant('a{ss}', value);
const state = new Map([
    ['studio-config', dict(config)], ['studio-prepay', dict(old)],
    ['studio-prepay-history', new GLib.Variant('a{sa(xds)}', {})],
    ['studio-prepay-status', dict({})], ['studio-spend-status', dict({})],
]);
const settings = {
    get_value: key => state.get(key), set_value: (key, value) => state.set(key, value),
    get_boolean: () => true,
    set_string: (key, value) => state.set(key, new GLib.Variant('s', value)),
};
const get = key => settings.get_value(key).deepUnpack();
assert(studioBridgeRequest(settings, {op: 'config'}).connection === null);
assert(saveStudioConfig(settings, bound));
assert(prepaidReading(get('studio-prepay'), bound).amount === 38.96);
assert(prepaidHistory(settings, bound).length === 1);
assert(studioBridgeRequest(settings, {op: 'config'}).connection === null);
const configRequest = {op: 'config', mode: 'existing-page'};
const {connection} = studioBridgeRequest(settings, configRequest);
assert(connection.billing === billing);
const request = {op: 'result', mode: 'existing-page', key: connection.key, billing, amount: '37.33', currency: 'EUR'};
assert(!studioBridgeRequest(settings, {...request, key: 'wrong'}, day).ok);
assert(!studioBridgeRequest(settings, {...request, billing: 'ABCDEF-123456-789ABC'}, day).ok);
assert(!studioBridgeRequest(settings, {...request, amount: 'not-a-number'}, day).ok);
assert(studioBridgeRequest(settings, request, day).ok);
const read = () => prepaidReading(get('studio-prepay'), bound);
assert(read().amount === 37.33 && read().source === 'browser' && read().time === day);
assert(prepaidHistory(settings, bound).map(p => p.amount).join() === '38.96,37.33');
assert(prepaidNotice(bound, read(), get('studio-prepay-status')) === null);
assert(studioBridgeRequest(settings, {...request, error: 'studioBrowserPage'}, day + 60000).ok);
assert(read().time === day && read().amount === 37.33);
assert(prepaidNotice(bound, read(), get('studio-prepay-status')));
for (let i = 1; i <= 5; i++)
    assert(studioBridgeRequest(settings, request, day + i * 300000).ok);
assert(prepaidHistory(settings, bound).length === 3);
assert(read().time === day + 5 * 300000);
assert(prepaidNotice(bound, read(), get('studio-prepay-status')) === null);
const other = {...bound, billing: 'ABCDEF-123456-789ABC'};
assert(saveStudioConfig(settings, other));
assert(prepaidReading(get('studio-prepay'), other) === null);
assert(prepaidHistory(settings, other).length === 0);
assert(!studioBridgeRequest(settings, request, day + 60 * 60000).ok);
print('✓ El puente valida la cuenta, conserva el histórico y distingue lectura manual, automática y fallida.');

assert(saveStudioConfig(settings, bound));
const fresh = studioBridgeRequest(settings, configRequest).connection;
assert(fresh.project === config.project);
const spend = {op:'spend', mode:'existing-page', ...fresh, balances:[{currency:'EUR', monthlyCost:4.29, cost:8.55, credits:-1.69, net:6.86}]};
assert(studioBridgeRequest(settings, spend, day).ok);
const readSpend = () => readStudioSnapshot(get('studio-last-reading'), bound);
assert(readSpend().source === 'browser' && readSpend().balances[0].monthlyCost === 4.29);
assert(readSpend().balances[0].net === 6.86);
assert(studioSpendNotice(bound, readSpend(), get('studio-spend-status')) === null);
assert(!studioBridgeRequest(settings, {...spend, project:'wrong-project'}, day).ok);
assert(!studioBridgeRequest(settings, {...spend, balances:[{...spend.balances[0],net:90}]}, day).ok);
assert(studioBridgeRequest(settings, {...spend, error:'studioSpendLoading'}, day + 60000).ok);
assert(readSpend().time === day && readSpend().balances[0].monthlyCost === 4.29);
assert(studioSpendNotice(bound, readSpend(), get('studio-spend-status')));
assert(readStudioSnapshot(get('studio-last-reading'), other) === null);
assert(saveStudioConfig(settings, {...bound, table:'export-project.billing.gcp_billing_export_v1_TEST'}));
assert(studioBridgeRequest(settings, configRequest).connection.project === null);
assert(!studioBridgeRequest(settings, spend, day).ok);
print('✓ Gasto automático aislado por proyecto y cuenta, total exacto, errores independientes y alternativa BigQuery.');
