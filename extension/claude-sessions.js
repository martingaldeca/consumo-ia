import GLib from 'gi://GLib';
import {UsageError, validDay} from './model.js';
import {discoverClaudeAccounts, readClaudeEmail} from './providers.js';
import {addUsage, SessionStore} from './sessions.js';

export function defaultClaudeSessionsRoot(config = GLib.getenv('CLAUDE_CONFIG_DIR')
    ?? GLib.build_filenamev([GLib.get_home_dir(), '.claude'])) {
    return GLib.build_filenamev([config, 'projects']);
}

function validCount(value) {
    return Number.isSafeInteger(value) && value >= 0;
}

export function claudeUsageFromLine(line) {
    if (!line.includes('"usage"'))
        return null;
    let record;
    try {
        record = JSON.parse(line);
    } catch (_error) {
        return null;
    }
    const message = record?.message;
    const usage = message?.usage;
    if (record?.type !== 'assistant' || !usage || message.model === '<synthetic>'
        || typeof record.timestamp !== 'string' || !validDay(record.timestamp.slice(0, 10)))
        return null;
    const timestamp = Date.parse(record.timestamp);
    const id = message.id || record.requestId || record.uuid;
    if (!Number.isFinite(timestamp) || typeof id !== 'string' || !id)
        return null;
    const input = usage.input_tokens;
    const output = usage.output_tokens;
    const created = usage.cache_creation_input_tokens ?? 0;
    const cached = usage.cache_read_input_tokens ?? 0;
    if (![input, output, created, cached, input + created + cached + output].every(validCount))
        return null;
    return {
        id: GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, id, -1),
        date: new Date(timestamp).toISOString().slice(0, 10),
        input: input + created, cached, output, tokens: input + created + cached + output,
    };
}

function mergeUsage(previous, next) {
    if (!previous)
        return next;
    // Claude writes cumulative snapshots for the same message during streaming.
    const input = Math.max(previous.input, next.input);
    const cached = Math.max(previous.cached, next.cached);
    const output = Math.max(previous.output, next.output);
    return {date: previous.date < next.date ? previous.date : next.date,
        input, cached, output, tokens: input + cached + output};
}

export class ClaudeSessionStore extends SessionStore {
    constructor(path = GLib.build_filenamev([GLib.get_user_data_dir(), 'consumo-ia', 'claude-sessions.json']),
        root = defaultClaudeSessionsRoot()) {
        super(path, root);
        this.errorCode = 'claudeSessions';
    }

    _normalizeCache(value) {
        const files = {};
        if (value?.version !== 1 || !value.files || typeof value.files !== 'object')
            return {version: 1, files};
        for (const [path, entry] of Object.entries(value.files)) {
            if (!path.endsWith('.jsonl') || !validCount(entry?.offset)
                || !entry.records || typeof entry.records !== 'object')
                continue;
            const records = {};
            for (const [id, usage] of Object.entries(entry.records)) {
                if (/^[a-f0-9]{64}$/.test(id) && validDay(usage?.date)
                    && [usage.input, usage.cached, usage.output, usage.input + usage.cached + usage.output].every(validCount))
                    records[id] = {date: usage.date, input: usage.input, cached: usage.cached,
                        output: usage.output, tokens: usage.input + usage.cached + usage.output};
            }
            files[path] = {offset: entry.offset, records};
        }
        return {version: 1, files};
    }

    _record(entry, line) {
        const usage = claudeUsageFromLine(line);
        if (!usage)
            return;
        entry.records ??= {};
        const {id, ...metrics} = usage;
        entry.records[id] = mergeUsage(entry.records[id], metrics);
    }

    _usage() {
        const records = {};
        for (const entry of Object.values(this.data.files)) {
            for (const [id, usage] of Object.entries(entry.records ?? {}))
                records[id] = mergeUsage(records[id], usage);
        }
        const daily = {};
        for (const usage of Object.values(records))
            addUsage(daily, usage);
        return daily;
    }
}

export function claudeSessionsCache(account) {
    return GLib.build_filenamev([GLib.get_user_data_dir(), 'consumo-ia',
        account.id === 'default' ? 'claude-sessions.json' : 'claude-sessions-' + account.id + '.json']);
}

export function combineClaudeSessions(accounts) {
    const collected = accounts.filter(account => !account.error);
    const daily = {};
    for (const account of collected) {
        for (const day of account.daily)
            daily[day.date] = (daily[day.date] ?? 0) + day.tokens;
    }
    const days = Object.entries(daily).map(([date, tokens]) => ({date, tokens})).sort((a, b) => a.date.localeCompare(b.date));
    const lifetimes = collected.map(account => account.summary.lifetimeTokens).filter(value => value !== null);
    const combined = {
        summary: {
            lifetimeTokens: lifetimes.length ? lifetimes.reduce((sum, value) => sum + value, 0) : null,
            peakDailyTokens: lifetimes.length ? days.reduce((highest, day) => Math.max(highest, day.tokens), 0) : null,
        },
        daily: days,
        accounts,
    };
    const scans = collected.map(account => account.localScanThrough);
    if (scans.length && scans.every(validDay))
        combined.localScanThrough = scans.reduce((first, day) => day < first ? day : first);
    return combined;
}

export async function fetchClaudeSessions(cancellable, accounts = discoverClaudeAccounts(), readEmail = readClaudeEmail) {
    const results = [];
    for (const account of accounts) {
        const store = new ClaudeSessionStore(claudeSessionsCache(account), defaultClaudeSessionsRoot(account.directory));
        const email = account.profile ? await readEmail(account.profile, cancellable) : null;
        await store.load();
        try {
            results.push({id: account.id, email, ...await store.collect(cancellable)});
        } catch (error) {
            if (error.code === 'timeout')
                throw error;
            results.push({id: account.id, email, error: error.code ?? 'claudeSessions'});
        }
    }
    if (results.every(account => account.error))
        throw new UsageError(results[0].error);
    return combineClaudeSessions(results);
}
