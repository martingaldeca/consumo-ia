import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {discoverClaudeAccounts, fetchClaude, readClaudeCredentials} from '../extension/providers.js';
import {UsageError} from '../extension/model.js';
import {UsageMonitor} from '../extension/monitor.js';

const directory = GLib.dir_make_tmp('consumo-ia-claude-test-XXXXXX');
const file = Gio.File.new_for_path(GLib.build_filenamev([directory, '.credentials.json']));
const loop = new GLib.MainLoop(null, false);
let failure = null;
let passed = 0;
function assert(value) {
    if (!value)
        throw new Error('Assertion failed');
}
function write(value) {
    file.replace_contents(JSON.stringify(value), null, false, Gio.FileCreateFlags.PRIVATE, null);
}
async function rejects(code) {
    try {
        await readClaudeCredentials(new Gio.Cancellable(), directory);
    } catch (error) {
        assert(error.code === code);
        return;
    }
    throw new Error('Expected credential error');
}
async function test(name, run) {
    await run();
    passed++;
    print('✓ ' + name);
}
async function run() {
    await test('Claude no interpreta credenciales ausentes o de MCP como una suscripción', async () => {
        await rejects('claudeCredentials');
        write({mcpOAuth: {}});
        await rejects('claudeCredentials');
        write({claudeAiOauth: {accessToken: ''}});
        await rejects('claudeCredentials');
        file.replace_contents('{invalid', null, false, Gio.FileCreateFlags.PRIVATE, null);
        await rejects('claudeCredentials');
    });
    await test('Una sesión caducada pide renovar Claude sin alterar el archivo', async () => {
        const expired = {claudeAiOauth: {accessToken: 'fake-expired', expiresAt: Date.now() - 1000}};
        write(expired);
        await rejects('claudeUnauthorized');
        const contents = new TextDecoder().decode(file.load_contents(null)[1]);
        assert(contents === JSON.stringify(expired));
    });
    await test('Las credenciales renovadas se leen en la próxima consulta sin copiarlas', async () => {
        const value = token => ({claudeAiOauth: {accessToken: token, subscriptionType: 'max', expiresAt: Date.now() + 60000}});
        write(value('fake-first'));
        assert((await readClaudeCredentials(new Gio.Cancellable(), directory)).accessToken === 'fake-first');
        const fresh = value('fake-renewed');
        write(fresh);
        const credentials = await readClaudeCredentials(new Gio.Cancellable(), directory);
        assert(credentials.accessToken === 'fake-renewed' && credentials.subscriptionType === 'max');
        assert(new TextDecoder().decode(file.load_contents(null)[1]) === JSON.stringify(fresh));
    });
    await test('Claude respeta cinco minutos entre consultas automáticas y permite actualizar a mano', async () => {
        let calls = 0;
        const monitor = new UsageMonitor(() => {}, {claude: async () => ({windows: [], calls: ++calls})});
        try {
            await monitor.refresh('claude', true);
            monitor.states.claude.attemptedAt = Date.now() - 60000;
            await monitor.refresh('claude', true);
            assert(calls === 1);
            monitor.states.claude.attemptedAt = Date.now() - 300001;
            await monitor.refresh('claude', true);
            assert(calls === 2);
            await monitor.refresh('claude');
            assert(calls === 3);
        } finally {
            monitor.dispose();
        }
    });
    await test('Los tokens locales de Claude se actualizan cada 15 minutos y al pulsar actualizar', async () => {
        let calls = 0;
        const monitor = new UsageMonitor(() => {}, {claudeSessions: async () => ({calls: ++calls})});
        try {
            await monitor.refresh('claudeSessions', true);
            monitor.states.claudeSessions.attemptedAt = Date.now() - 300001;
            await monitor.refresh('claudeSessions', true);
            assert(calls === 1);
            monitor.states.claudeSessions.attemptedAt = Date.now() - 900001;
            await monitor.refresh('claudeSessions', true);
            assert(calls === 2);
            await monitor.refresh('claudeSessions');
            assert(calls === 3);
            monitor.setEnabled('claudeSessions', false);
            await monitor.refresh('claudeSessions');
            assert(calls === 3);
        } finally {
            monitor.dispose();
        }
    });
    await test('Un fallo de Claude conserva su cuota y no bloquea Codex ni DeepSeek', async () => {
        let fail = false;
        const monitor = new UsageMonitor(() => {}, {
            claude: async () => {
                if (fail)
                    throw {code: 'claudeUnauthorized'};
                return {windows: [{remaining: 75}]};
            },
            codex: async () => ({windows: []}), deepseek: async () => ({balances: []}),
        });
        try {
            await monitor.refreshAll();
            const updatedAt = monitor.states.claude.updatedAt;
            fail = true;
            await monitor.refreshAll();
            assert(monitor.states.claude.error === 'claudeUnauthorized');
            assert(monitor.states.claude.data.windows[0].remaining === 75);
            assert(monitor.states.claude.updatedAt === updatedAt);
            assert(monitor.states.codex.data && monitor.states.deepseek.data && monitor.jobs.size === 0);
        } finally {
            monitor.dispose();
        }
    });
    await test('Detecta cada ~/.claude-<nombre> con sesión como otra cuenta, tras la principal', async () => {
        const home = GLib.dir_make_tmp('consumo-ia-claude-home-XXXXXX');
        const created = [];
        const make = (name, credentials) => {
            const path = GLib.build_filenamev([home, name]);
            GLib.mkdir_with_parents(path, 0o700);
            created.push(path);
            if (credentials) {
                const credentialsPath = GLib.build_filenamev([path, '.credentials.json']);
                GLib.file_set_contents(credentialsPath, '{}');
                created.push(credentialsPath);
            }
        };
        try {
            make('.claude', true);
            make('.claude-zeta', true);
            make('.claude-equipo', true);
            make('.claude-sin-sesion', false);
            const accounts = discoverClaudeAccounts(home, GLib.build_filenamev([home, '.claude']));
            assert(accounts.map(account => account.id).join() === 'default,equipo,zeta');
            assert(accounts[0].profile === GLib.build_filenamev([home, '.claude.json']));
            assert(accounts[1].directory === GLib.build_filenamev([home, '.claude-equipo']));
            assert(accounts[1].profile === GLib.build_filenamev([home, '.claude-equipo', '.claude.json']));
        } finally {
            for (const path of created.reverse())
                Gio.File.new_for_path(path).delete(null);
            Gio.File.new_for_path(home).delete(null);
        }
    });
    await test('Varias cuentas se consultan por separado y una caída conserva su último dato', async () => {
        const accounts = [{id: 'default', directory: '/a', profile: '/a.json'}, {id: 'ops', directory: '/b', profile: '/b.json'}];
        const cache = new Map();
        const failing = new Set();
        const fetchAccount = async (_cancellable, directory) => {
            if (failing.has(directory))
                throw new UsageError('claudeUnauthorized');
            return {windows: [{title: 'Semanal', remaining: directory === '/a' ? 46 : 80}], plan: 'Max'};
        };
        const readEmail = async path => path === '/b.json' ? 'ops@example.com' : null;
        const options = {accounts, fetchAccount, readEmail, cache};
        let data = await fetchClaude(new Gio.Cancellable(), options);
        assert(data.accounts.length === 2 && data.windows[0].remaining === 46 && data.plan === 'Max');
        assert(data.accounts[1].email === 'ops@example.com' && data.accounts[1].windows[0].remaining === 80);
        failing.add('/b');
        data = await fetchClaude(new Gio.Cancellable(), options);
        assert(data.accounts[0].error === null && data.accounts[1].error === 'claudeUnauthorized');
        assert(data.accounts[1].windows[0].remaining === 80);
        failing.add('/a');
        try {
            await fetchClaude(new Gio.Cancellable(), options);
            throw new Error('Expected every account to fail');
        } catch (error) {
            assert(error.code === 'claudeUnauthorized');
        }
    });
    print(passed + ' pruebas de Claude correctas.');
}
run().catch(error => { failure = error; }).finally(() => {
    if (file.query_exists(null))
        file.delete(null);
    Gio.File.new_for_path(directory).delete(null);
    loop.quit();
});
loop.run();
if (failure)
    throw failure;
