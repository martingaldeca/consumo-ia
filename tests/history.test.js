import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {HistoryStore, claudeHistory, emptyHistory, normalizeHistory, recordSample} from '../extension/history.js';

const loop = new GLib.MainLoop(null, false);
let failure = null;
let passed = 0;
function assert(value) {
    if (!value)
        throw new Error('Assertion failed');
}
async function test(name, run) {
    await run();
    passed++;
    print('✓ ' + name);
}
const now = Date.now();
const quota = reset => ({windows: [{id: 'secondary', windowMinutes: 10080, usedPercent: 13, resetsAt: reset}]});
const balance = total => ({balances: [{currency: 'USD', total, paid: total, promotional: 0}]});
async function run() {
    await test('Una muestra por intervalo y un nuevo punto al reiniciar la cuota', () => {
        const data = emptyHistory();
        const time = Math.floor(now / 300000) * 300000;
        assert(recordSample(data, 'codex', quota(now + 86400000), time));
        assert(!recordSample(data, 'codex', quota(now + 86400000), time + 1));
        assert(recordSample(data, 'codex', quota(now + 7 * 86400000), time + 2));
        assert(data.quota.length === 2);
    });
    await test('El historial de Claude no mezcla cuotas y recupera archivos anteriores', () => {
        const old = {version: 1, quota: [], balances: []};
        const data = normalizeHistory(old, now);
        assert(data.claudeQuota.length === 0);
        const time = Math.floor(now / 300000) * 300000;
        const claude = {windows: [
            {id: 'five_hour', windowMinutes: 300, usedPercent: 20, resetsAt: now + 3600000},
            {id: 'seven_day', windowMinutes: 10080, usedPercent: 8, resetsAt: now + 86400000},
        ]};
        assert(recordSample(data, 'claude', claude, time));
        assert(!recordSample(data, 'claude', claude, time + 1));
        recordSample(data, 'codex', quota(now + 86400000), time);
        assert(data.quota[0].used === 13 && data.claudeQuota[0].used === 8);
        assert(normalizeHistory(data, now).claudeQuota.length === 1);
        data.claudeQuota.push({time: now - 60 * 86400000, used: 2, reset: null});
        data.claudeQuota.push({time: now, used: 'invalid', reset: null});
        assert(normalizeHistory(data, now).claudeQuota.length === 2);
    });
    await test('Cada cuenta de Claude guarda su propia evolución y una cuenta caída no añade muestras', () => {
        const data = normalizeHistory({version: 1, quota: [], claudeQuota: [], balances: []}, now);
        const time = Math.floor(now / 300000) * 300000;
        const weekly = used => [{id: 'seven_day', windowMinutes: 10080, usedPercent: used, resetsAt: now + 86400000}];
        const claude = (ops, error = null) => ({windows: weekly(8), accounts: [
            {id: 'default', windows: weekly(8), error: null},
            {id: 'ops', windows: weekly(ops), error},
            {id: 'sin-semanal', windows: [], error: null},
        ]});
        assert(recordSample(data, 'claude', claude(38), time));
        assert(!recordSample(data, 'claude', claude(38), time + 1));
        assert(!recordSample(data, 'claude', {...claude(99, 'network'), accounts: claude(99, 'network').accounts.slice(1)}, time + 300000));
        assert(data.claudeQuota.length === 1 && data.claudeQuota[0].used === 8);
        assert(claudeHistory(data, 'ops').length === 1 && claudeHistory(data, 'ops')[0].used === 38);
        assert(claudeHistory(data, 'default') === data.claudeQuota && claudeHistory(data, 'constructor').length === 0);
        assert(!Object.hasOwn(data.claudeAccounts, 'sin-semanal'));
        const restored = normalizeHistory(JSON.parse(JSON.stringify({...data,
            claudeAccounts: {...data.claudeAccounts, 'ruta/rara': [], default: [{time, used: 1, reset: null}], roto: 'x'}})), now + 600000);
        assert(Object.keys(restored.claudeAccounts).join() === 'ops' && restored.claudeAccounts.ops[0].used === 38);
    });
    await test('Saldo cero, negativo y recargas se conservan sin inferir gasto', () => {
        const data = emptyHistory();
        recordSample(data, 'deepseek', balance(0), now - 600000);
        recordSample(data, 'deepseek', balance(-1), now - 300000);
        recordSample(data, 'deepseek', balance(10), now);
        assert(data.balances.map(point => point.total).join() === '0,-1,10');
    });
    await test('Conserva todo el historial y rechaza datos corruptos o futuros', () => {
        const data = emptyHistory();
        data.quota.push({time: now - 60 * 86400000, used: 10, reset: now});
        data.quota.push({time: now, used: 13, reset: null, unexpected: 'discard'});
        data.quota.push({time: now, used: 'invalid', reset: null});
        data.quota.push({time: now + 1, used: 10, reset: null});
        const clean = normalizeHistory(data, now);
        assert(clean.quota.length === 2 && !Object.hasOwn(clean.quota[1], 'unexpected'));
    });
    await test('Registrar y cargar no recorta muestras antiguas ni el número de puntos', () => {
        const data = emptyHistory();
        const start = now - 120 * 86400000;
        for (let index = 0; index < 10000; index++) {
            const time = start + index * 300000;
            recordSample(data, 'codex', quota(null), time);
            recordSample(data, 'claude', quota(null), time);
            recordSample(data, 'deepseek', balance(10), time);
        }
        recordSample(data, 'deepseek', balance(9), now);
        const clean = normalizeHistory(data, now);
        assert(clean.quota.length === 10000 && clean.claudeQuota.length === 10000);
        assert(clean.balances.length === 10001 && clean.balances[0].time === start);
    });
    await test('Escritura atómica, permisos privados y recuperación al reiniciar', async () => {
        const directory = GLib.dir_make_tmp('consumo-ia-history-test-XXXXXX');
        const path = GLib.build_filenamev([directory, 'history.json']);
        const store = new HistoryStore(path);
        try {
            await store.load();
            assert(store.ready && !store.error);
            store.record('codex', {data: quota(now + 86400000), updatedAt: now, error: null});
            store.record('deepseek', {data: balance(12.34), updatedAt: now, error: null});
            await store.flush();
            assert(!store.error);
            const mode = store.file.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null).get_attribute_uint32('unix::mode');
            assert((mode & 0o777) === 0o600);
            const restored = new HistoryStore(path);
            await restored.load();
            assert(restored.data.quota.length === 1 && restored.data.balances[0].total === 12.34);
        } finally {
            if (store.file.query_exists(null))
                store.file.delete(null);
            Gio.File.new_for_path(directory).delete(null);
        }
    });
    print(passed + ' pruebas de historial correctas.');
}
run().catch(error => { failure = error; }).finally(() => loop.quit());
loop.run();
if (failure)
    throw failure;
