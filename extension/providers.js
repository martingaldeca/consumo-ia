import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';
import Secret from 'gi://Secret';
import {normalizeCodex, normalizeClaude, normalizeDeepSeek, normalizeActivity, normalizeResetCredits, UsageError} from './model.js';

export function claudeConfigDir() {
    return GLib.getenv('CLAUDE_CONFIG_DIR') ?? GLib.build_filenamev([GLib.get_home_dir(), '.claude']);
}

// La cuenta principal es la de `claude`; cada `~/.claude-<nombre>` con sesión iniciada
// (por ejemplo, un alias con CLAUDE_CONFIG_DIR) se muestra como una cuenta más.
export function discoverClaudeAccounts(home = GLib.get_home_dir(), primary = claudeConfigDir(),
    primaryProfile = GLib.getenv('CLAUDE_CONFIG_DIR') ? null : GLib.build_filenamev([home, '.claude.json'])) {
    const accounts = [{id: 'default', directory: primary,
        profile: primaryProfile ?? GLib.build_filenamev([primary, '.claude.json'])}];
    const extras = [];
    let enumerator = null;
    try {
        enumerator = Gio.File.new_for_path(home).enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);
        let info;
        while ((info = enumerator.next_file(null))) {
            const name = info.get_name();
            const directory = GLib.build_filenamev([home, name]);
            if (!/^\.claude-[A-Za-z0-9._-]+$/.test(name) || info.get_file_type() !== Gio.FileType.DIRECTORY || directory === primary
                || !GLib.file_test(GLib.build_filenamev([directory, '.credentials.json']), GLib.FileTest.IS_REGULAR))
                continue;
            extras.push({id: name.slice('.claude-'.length), directory, profile: GLib.build_filenamev([directory, '.claude.json'])});
        }
    } catch (_error) {
    } finally {
        try {
            enumerator?.close(null);
        } catch (_error) {
        }
    }
    return [...accounts, ...extras.sort((a, b) => a.id.localeCompare(b.id))];
}

export async function readClaudeEmail(path, cancellable) {
    try {
        const file = Gio.File.new_for_path(path);
        const bytes = await new Promise((resolve, reject) => {
            file.load_contents_async(cancellable, (_source, result) => {
                try { resolve(file.load_contents_finish(result)[1]); } catch (error) { reject(error); }
            });
        });
        const email = JSON.parse(new TextDecoder().decode(bytes))?.oauthAccount?.emailAddress;
        return typeof email === 'string' && email.trim() ? email.trim() : null;
    } catch (_error) {
        return null;
    }
}

export async function readClaudeCredentials(cancellable, directory = null) {
    const config = directory ?? claudeConfigDir();
    const file = Gio.File.new_for_path(GLib.build_filenamev([config, '.credentials.json']));
    try {
        const bytes = await new Promise((resolve, reject) => {
            file.load_contents_async(cancellable, (_source, result) => {
                try { resolve(file.load_contents_finish(result)[1]); } catch (error) { reject(error); }
            });
        });
        const credentials = JSON.parse(new TextDecoder().decode(bytes)).claudeAiOauth;
        if (typeof credentials?.accessToken !== 'string' || !credentials.accessToken.trim())
            throw new UsageError('claudeCredentials');
        if (Number.isFinite(credentials.expiresAt) && credentials.expiresAt <= Date.now())
            throw new UsageError('claudeUnauthorized');
        return credentials;
    } catch (error) {
        throw error instanceof UsageError ? error : new UsageError('claudeCredentials');
    }
}

const claudeCache = new Map();

export async function fetchClaude(cancellable, {
    accounts = discoverClaudeAccounts(), fetchAccount = fetchClaudeUsage, readEmail = readClaudeEmail, cache = claudeCache,
} = {}) {
    const results = await Promise.all(accounts.map(async account => {
        const email = await readEmail(account.profile, cancellable);
        try {
            const usage = await fetchAccount(cancellable, account.directory);
            cache.set(account.directory, usage);
            return {id: account.id, email, ...usage, error: null};
        } catch (error) {
            // Una cuenta caída conserva su último dato sin ocultar las demás.
            return {id: account.id, email, windows: [], plan: null, ...cache.get(account.directory),
                error: error instanceof UsageError ? error.code : 'network'};
        }
    }));
    if (results.every(account => account.error))
        throw new UsageError(results[0].error);
    return {windows: results[0].windows, plan: results[0].plan, accounts: results};
}

export async function fetchClaudeUsage(cancellable, directory = null) {
    const credentials = await readClaudeCredentials(cancellable, directory);
    if (cancellable.is_cancelled())
        throw new UsageError('timeout');
    const session = new Soup.Session({timeout: 15, user_agent: 'ConsumoIA/2.0'});
    const message = Soup.Message.new('GET', 'https://api.anthropic.com/api/oauth/usage');
    message.set_flags(Soup.MessageFlags.NO_REDIRECT);
    message.request_headers.append('Authorization', 'Bearer ' + credentials.accessToken);
    message.request_headers.append('anthropic-beta', 'oauth-2025-04-20');
    message.request_headers.append('Accept', 'application/json');
    try {
        const bytes = await new Promise((resolve, reject) => {
            session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable, (_source, result) => {
                try { resolve(session.send_and_read_finish(result)); } catch (_error) { reject(new UsageError('network')); }
            });
        });
        if ([401, 403].includes(message.status_code))
            throw new UsageError('claudeUnauthorized');
        if (message.status_code === 429)
            throw new UsageError('rateLimit');
        if (message.status_code !== 200)
            throw new UsageError('unavailable');
        try {
            return {...normalizeClaude(JSON.parse(new TextDecoder().decode(bytes.get_data()))),
                plan: ({max: 'Max', pro: 'Pro', team: 'Team', enterprise: 'Enterprise'})[credentials.subscriptionType] ?? null};
        } catch (error) {
            throw error instanceof UsageError ? error : new UsageError('invalid');
        }
    } finally {
        session.abort();
    }
}

function credentialSchema() {
    return new Secret.Schema('org.gnome.shell.extensions.consumo-ia', Secret.SchemaFlags.NONE, {
        provider: Secret.SchemaAttributeType.STRING,
    });
}

function lookupToken(cancellable) {
    return new Promise((resolve, reject) => {
        Secret.password_lookup(credentialSchema(), {provider: 'deepseek'}, cancellable, (_source, result) => {
            try {
                resolve(Secret.password_lookup_finish(result));
            } catch (_error) {
                reject(new UsageError('keyring'));
            }
        });
    });
}

export async function readToken(cancellable, lookup = lookupToken, reconnect = () => Secret.Service.disconnect()) {
    for (let attempt = 0; attempt < 2; attempt++) {
        if (cancellable?.is_cancelled())
            throw new UsageError('timeout');
        try {
            return await lookup(cancellable);
        } catch (_error) {
            if (cancellable?.is_cancelled())
                throw new UsageError('timeout');
            if (attempt)
                throw new UsageError('keyring');
            // A restarted keyring invalidates libsecret's cached D-Bus session.
            reconnect();
        }
    }
}

export async function readDeepSeekClientToken(cancellable, {
    keyFile = GLib.getenv('DEEPSEEK_KEY_FILE') ?? GLib.build_filenamev([GLib.get_user_config_dir(), 'deepseek', 'api_key']),
    environmentToken = GLib.getenv('DEEPSEEK_API_KEY'),
} = {}) {
    if (cancellable?.is_cancelled())
        throw new UsageError('timeout');
    if (environmentToken?.trim())
        return environmentToken.trim();
    const file = Gio.File.new_for_path(keyFile);
    try {
        const bytes = await new Promise((resolve, reject) => {
            file.load_contents_async(cancellable, (_source, result) => {
                try { resolve(file.load_contents_finish(result)[1]); } catch (error) { reject(error); }
            });
        });
        return new TextDecoder().decode(bytes).trim() || null;
    } catch (_error) {
        if (cancellable?.is_cancelled())
            throw new UsageError('timeout');
        return null;
    }
}

export async function resolveDeepSeekToken(cancellable, {lookup = readToken, readLocal = readDeepSeekClientToken} = {}) {
    let keyringError = null;
    try {
        const token = await lookup(cancellable);
        if (token)
            return token;
    } catch (error) {
        if (error.code !== 'keyring')
            throw error;
        keyringError = error;
    }
    const token = await readLocal(cancellable);
    if (!token && keyringError)
        throw keyringError;
    return token;
}

export function storeToken(token, cancellable) {
    return new Promise((resolve, reject) => {
        Secret.password_store(credentialSchema(), {provider: 'deepseek'}, Secret.COLLECTION_DEFAULT,
            'Consumo IA · DeepSeek', token, cancellable, (_source, result) => {
                try {
                    if (!Secret.password_store_finish(result))
                        throw new UsageError('keyring');
                    resolve();
                } catch (_error) {
                    reject(new UsageError('keyring'));
                }
            });
    });
}

export function fetchCodex(cancellable) {
    const binary = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'codexbar']);
    if (!GLib.file_test(binary, GLib.FileTest.IS_EXECUTABLE))
        return Promise.reject(new UsageError('missingBinary'));
    return new Promise((resolve, reject) => {
        let process;
        let cancelId = 0;
        try {
            process = Gio.Subprocess.new([binary, 'usage', '--provider', 'codex', '--source', 'oauth', '--format', 'json', '--no-credits'],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            cancelId = cancellable.connect(() => process.force_exit());
            process.communicate_utf8_async(null, cancellable, (_source, result) => {
                if (cancelId)
                    cancellable.disconnect(cancelId);
                try {
                    const [, stdout] = process.communicate_utf8_finish(result);
                    if (!process.get_successful())
                        throw new UsageError('codex');
                    resolve(normalizeCodex(JSON.parse(stdout)));
                } catch (error) {
                    reject(error instanceof UsageError ? error : new UsageError('codex'));
                }
            });
        } catch (_error) {
            if (cancelId)
                cancellable.disconnect(cancelId);
            process?.force_exit();
            reject(new UsageError('codex'));
        }
    });
}

export async function fetchDeepSeek(cancellable, suppliedToken = null) {
    const token = suppliedToken ?? await resolveDeepSeekToken(cancellable);
    if (!token)
        throw new UsageError('credentials');
    if (cancellable.is_cancelled())
        throw new UsageError('timeout');
    const session = new Soup.Session({timeout: 15, user_agent: 'ConsumoIA/1.0'});
    const message = Soup.Message.new('GET', 'https://api.deepseek.com/user/balance');
    message.set_flags(Soup.MessageFlags.NO_REDIRECT);
    message.request_headers.append('Authorization', 'Bearer ' + token);
    message.request_headers.append('Accept', 'application/json');
    try {
        const bytes = await new Promise((resolve, reject) => {
            session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable, (_source, result) => {
                try {
                    resolve(session.send_and_read_finish(result));
                } catch (_error) {
                    reject(new UsageError('network'));
                }
            });
        });
        if ([401, 403].includes(message.status_code))
            throw new UsageError('unauthorized');
        if (message.status_code === 429)
            throw new UsageError('rateLimit');
        if (message.status_code !== 200)
            throw new UsageError('unavailable');
        try {
            return normalizeDeepSeek(JSON.parse(new TextDecoder().decode(bytes.get_data())));
        } catch (error) {
            throw error instanceof UsageError ? error : new UsageError('invalid');
        }
    } finally {
        session.abort();
    }
}

export async function fetchCodexActivity(cancellable) {
    const binary = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'codex']);
    if (!GLib.file_test(binary, GLib.FileTest.IS_EXECUTABLE))
        throw new UsageError('unsupported');
    let process;
    let cancelId = 0;
    try {
        process = Gio.Subprocess.new([binary, 'app-server', '--stdio'],
            Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        cancelId = cancellable.connect(() => process.force_exit());
        const input = new Gio.DataInputStream({base_stream: process.get_stdout_pipe()});
        const output = process.get_stdin_pipe();
        let bytesRead = 0;
        const send = message => new Promise((resolve, reject) => {
            output.write_all_async(new TextEncoder().encode(JSON.stringify(message) + '\n'), GLib.PRIORITY_DEFAULT, cancellable, (_source, result) => {
                try {
                    output.write_all_finish(result);
                    resolve();
                } catch (error) {
                    reject(error);
                }
            });
        });
        const line = () => new Promise((resolve, reject) => {
            input.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (_source, result) => {
                try {
                    const [text, length] = input.read_line_finish_utf8(result);
                    bytesRead += length;
                    if (text === null || bytesRead > 8 * 1024 * 1024)
                        throw new UsageError('activity');
                    resolve(JSON.parse(text));
                } catch (error) {
                    reject(error);
                }
            });
        });
        const receive = async id => {
            while (!cancellable.is_cancelled()) {
                const response = await line();
                if (response.id !== id)
                    continue;
                if (response.error)
                    throw new UsageError([-32601, -32600].includes(response.error.code) ? 'unsupported' : 'activity');
                return response.result;
            }
            throw new UsageError('timeout');
        };
        await send({id: 1, method: 'initialize', params: {clientInfo: {name: 'consumo_ia', version: '2.0'}, capabilities: {experimentalApi: true}}});
        await receive(1);
        await send({method: 'initialized', params: {}});
        await send({id: 2, method: 'account/usage/read', params: {}});
        const activity = normalizeActivity(await receive(2));
        let resets = null;
        try {
            await send({id: 3, method: 'account/rateLimits/read', params: {}});
            resets = normalizeResetCredits(await receive(3));
        } catch (error) {
            // Un Codex sin reinicios de límite no invalida las estadísticas de tokens.
            if (cancellable.is_cancelled())
                throw error;
        }
        return {...activity, resetCredits: resets};
    } catch (error) {
        throw error instanceof UsageError ? error : new UsageError('activity');
    } finally {
        if (cancelId)
            cancellable.disconnect(cancelId);
        if (process) {
            process.force_exit();
            process.wait_async(null, (_source, result) => {
                try {
                    process.wait_finish(result);
                } catch (_error) {
                }
            });
        }
    }
}
