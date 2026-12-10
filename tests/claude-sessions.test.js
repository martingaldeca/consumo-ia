import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {ClaudeSessionStore, claudeUsageFromLine, combineClaudeSessions, defaultClaudeSessionsRoot} from '../extension/claude-sessions.js';
import {tokenPeriod, tokenTotals} from '../extension/model.js';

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
const usage = {input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 80, cache_creation_input_tokens: 30,
    cache_creation: {ephemeral_1h_input_tokens: 30}};
const record = (id, counts = usage, timestamp = '2026-11-01T10:00:00Z', extra = {}) => JSON.stringify({
    type: 'assistant', timestamp, uuid: 'uuid-' + id, requestId: 'req-' + id,
    message: {id, model: 'claude-opus-test', usage: counts, content: [{text: 'PRIVATE-CONVERSATION'}]}, ...extra,
});
const directory = GLib.dir_make_tmp('consumo-ia-claude-sessions-XXXXXX');
const root = GLib.build_filenamev([directory, 'projects']);
const cache = GLib.build_filenamev([directory, 'claude-sessions.json']);
function append(relative, text) {
    const file = Gio.File.new_for_path(GLib.build_filenamev([root, relative]));
    GLib.mkdir_with_parents(file.get_parent().get_path(), 0o700);
    const stream = file.append_to(Gio.FileCreateFlags.PRIVATE, null);
    stream.write_all(new TextEncoder().encode(text), null);
    stream.close(null);
}
async function collect() {
    const store = new ClaudeSessionStore(cache, root);
    await store.load();
    return store.collect(null);
}
function removeTree(path) {
    const file = Gio.File.new_for_path(path);
    if (file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) === Gio.FileType.DIRECTORY) {
        const enumerator = file.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
        let info;
        while ((info = enumerator.next_file(null)))
            removeTree(GLib.build_filenamev([path, info.get_name()]));
        enumerator.close(null);
    }
    file.delete(null);
}
async function run() {
    await test('Claude suma entrada, salida, lectura y creación de caché una sola vez', () => {
        const parsed = claudeUsageFromLine(record('first'));
        assert(parsed.tokens === 140 && parsed.input === 40 && parsed.cached === 80 && parsed.output === 20);
        assert(parsed.date === '2026-11-01');
        assert(claudeUsageFromLine(record('no-cache', {input_tokens: 5, output_tokens: 3})).tokens === 8);
        assert(claudeUsageFromLine(record('offset', usage, '2026-11-02T00:30:00+02:00')).date === '2026-11-01');
        assert(defaultClaudeSessionsRoot('/tmp/claude-config') === '/tmp/claude-config/projects');
    });
    await test('Ignora registros sin uso válido y respuestas sintéticas', () => {
        for (const line of ['{roto', record('bad', {...usage, input_tokens: -1}),
            record('bad', {...usage, output_tokens: '20'}), record('bad', usage, 'fecha'),
            record('bad', usage, '2026-02-30T10:00:00Z'),
            record('bad', usage, undefined, {type: 'user'}),
            record('bad', usage, undefined, {message: {model: '<synthetic>', usage}}),
            record('bad', {...usage, cache_read_input_tokens: -2}),
            record('bad', {...usage, cache_creation_input_tokens: Number.MAX_SAFE_INTEGER})])
            assert(claudeUsageFromLine(line) === null);
    });
    await test('Sin sesiones informa de un error recuperable propio de Claude', async () => {
        let code = null;
        try {
            await collect();
        } catch (error) {
            code = error.code;
        }
        assert(code === 'claudeSessions');
    });
    await test('El streaming actualiza el uso sin duplicarlo entre consultas ni ficheros', async () => {
        append('project/session.jsonl', record('first', {...usage, output_tokens: 1}) + '\n');
        assert((await collect()).summary.lifetimeTokens === 121);
        append('project/session.jsonl', record('first') + '\n' + record('first') + '\n');
        append('project/copied-session.jsonl', record('first') + '\n');
        append('project/session/subagents/agent.jsonl', record('agent', {input_tokens: 7, output_tokens: 3}) + '\n');
        const data = await collect();
        assert(data.summary.lifetimeTokens === 150 && data.summary.peakDailyTokens === 150);
        assert(data.daily.length === 1 && data.daily[0].tokens === 150);
        assert((await collect()).summary.lifetimeTokens === 150);
        const now = Date.parse('2026-11-01T18:00:00Z');
        assert(tokenPeriod(data, 1, now).total === 150 && tokenTotals(data, now).month === 150);
        const saved = new TextDecoder().decode(Gio.File.new_for_path(cache).load_contents(null)[1]);
        assert(!saved.includes('PRIVATE-CONVERSATION') && !saved.includes('req-first') && !saved.includes('uuid-first'));
        const mode = Gio.File.new_for_path(cache).query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null).get_attribute_uint32('unix::mode');
        assert((mode & 0o077) === 0);
    });
    await test('Una línea incompleta se termina en la próxima consulta', async () => {
        const line = record('partial', {input_tokens: 1, output_tokens: 1});
        append('project/partial.jsonl', line.slice(0, 35));
        assert((await collect()).summary.lifetimeTokens === 150);
        append('project/partial.jsonl', line.slice(35) + '\n');
        assert((await collect()).summary.lifetimeTokens === 152);
    });
    await test('La truncación y el caché corrupto se reconstruyen sin conservar recuentos antiguos', async () => {
        Gio.File.new_for_path(GLib.build_filenamev([root, 'project', 'session', 'subagents', 'agent.jsonl']))
            .replace(null, false, Gio.FileCreateFlags.PRIVATE, null).close(null);
        assert((await collect()).summary.lifetimeTokens === 142);
        Gio.File.new_for_path(cache).replace_contents('{roto', null, false, Gio.FileCreateFlags.PRIVATE, null);
        assert((await collect()).summary.lifetimeTokens === 142);
    });
    await test('Las sesiones de varias cuentas se suman sin perder el desglose por cuenta', () => {
        const combined = combineClaudeSessions([
            {id: 'default', summary: {lifetimeTokens: 300, peakDailyTokens: 200}, localScanThrough: '2026-11-02',
                daily: [{date: '2026-11-01', tokens: 100}, {date: '2026-11-02', tokens: 200}]},
            {id: 'ops', summary: {lifetimeTokens: 50, peakDailyTokens: 50}, localScanThrough: '2026-11-02',
                daily: [{date: '2026-11-02', tokens: 50}]},
            {id: 'nueva', error: 'claudeSessions'},
        ]);
        assert(combined.summary.lifetimeTokens === 350 && combined.summary.peakDailyTokens === 250);
        assert(combined.daily.map(day => day.date + ':' + day.tokens).join() === '2026-11-01:100,2026-11-02:250');
        assert(combined.localScanThrough === '2026-11-02' && combined.accounts.length === 3);
        assert(tokenPeriod(combined.accounts[1], 1, Date.parse('2026-11-02T12:00:00Z')).total === 50);
    });
    print(passed + ' pruebas de tokens de Claude correctas.');
}
run().catch(error => { failure = error; }).finally(() => {
    removeTree(directory);
    loop.quit();
});
loop.run();
if (failure)
    throw failure;
