import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {weeklyWindow} from './model.js';

export const SAMPLE_MS = 5 * 60000;

// `claudeQuota` es la cuenta principal; las demás cuentas de Claude van en `claudeAccounts`.
export function emptyHistory() {
    return {version: 1, quota: [], claudeQuota: [], claudeAccounts: {}, balances: []};
}

function accountKey(id) {
    return typeof id === 'string' && /^[A-Za-z0-9._-]+$/.test(id) && !['default', '__proto__'].includes(id);
}

export function claudeHistory(history, id) {
    if (id === 'default')
        return history.claudeQuota;
    return Object.hasOwn(history.claudeAccounts ?? {}, id) ? history.claudeAccounts[id] : [];
}

export function normalizeHistory(value, now = Date.now()) {
    if (!value || value.version !== 1 || !Array.isArray(value.quota) || !Array.isArray(value.balances))
        throw new Error('invalid-history');
    const validTime = point => Number.isFinite(point?.time) && point.time >= 0 && point.time <= now;
    const cleanQuota = points => points.filter(point => validTime(point) && Number.isFinite(point.used) && point.used >= 0
        && (point.reset === null || Number.isFinite(point.reset)))
        .map(({time, used, reset}) => ({time, used, reset})).sort((a, b) => a.time - b.time);
    const balances = value.balances.filter(point => validTime(point) && /^[A-Z]{3}$/.test(point.currency)
        && ['total', 'paid', 'promotional'].every(key => Number.isFinite(point[key])))
        .map(({time, currency, total, paid, promotional}) => ({time, currency, total, paid, promotional}))
        .sort((a, b) => a.time - b.time);
    const claudeAccounts = {};
    for (const [id, points] of Object.entries(value.claudeAccounts && typeof value.claudeAccounts === 'object' ? value.claudeAccounts : {})) {
        if (accountKey(id) && Array.isArray(points))
            claudeAccounts[id] = cleanQuota(points);
    }
    return {version: 1, quota: cleanQuota(value.quota),
        claudeQuota: cleanQuota(Array.isArray(value.claudeQuota) ? value.claudeQuota : []), claudeAccounts, balances};
}

export function recordSample(history, provider, data, time = Date.now()) {
    const sameSlot = point => point && Math.floor(point.time / SAMPLE_MS) === Math.floor(time / SAMPLE_MS);
    const sampleQuota = (samples, window) => {
        if (!window || (sameSlot(samples.at(-1)) && samples.at(-1).reset === window.resetsAt))
            return false;
        samples.push({time, used: window.usedPercent, reset: window.resetsAt});
        return true;
    };
    if (provider === 'codex') {
        return sampleQuota(history.quota, weeklyWindow(data));
    } else if (provider === 'claude') {
        let changed = false;
        for (const account of data.accounts ?? [{id: 'default', windows: data.windows}]) {
            // Una cuenta caída conserva su último dato: no es una muestra nueva.
            if (account.error || !weeklyWindow(account) || (account.id !== 'default' && !accountKey(account.id)))
                continue;
            if (account.id !== 'default' && !Object.hasOwn(history.claudeAccounts ??= {}, account.id))
                history.claudeAccounts[account.id] = [];
            changed = sampleQuota(claudeHistory(history, account.id), weeklyWindow(account)) || changed;
        }
        return changed;
    } else if (provider === 'deepseek') {
        let changed = false;
        for (const balance of data.balances) {
            const last = history.balances.findLast(point => point.currency === balance.currency);
            if (!sameSlot(last)) {
                history.balances.push({time, ...balance});
                changed = true;
            }
        }
        return changed;
    }
    return false;
}

export class HistoryStore {
    constructor(path = GLib.build_filenamev([GLib.get_user_data_dir(), 'consumo-ia', 'history.json'])) {
        this.file = Gio.File.new_for_path(path);
        this.data = emptyHistory();
        this.error = null;
        this.ready = false;
        this._saving = null;
        this._dirty = false;
    }

    async load() {
        try {
            const bytes = await new Promise((resolve, reject) => {
                this.file.load_contents_async(null, (_source, result) => {
                    try { resolve(this.file.load_contents_finish(result)[1]); } catch (error) { reject(error); }
                });
            });
            this.data = normalizeHistory(JSON.parse(new TextDecoder().decode(bytes)));
        } catch (error) {
            if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                this.error = 'No se pudo recuperar el historial local.';
        }
        this.ready = true;
    }

    record(provider, state) {
        if (!this.ready || !state.data || state.error || !state.updatedAt)
            return;
        if (recordSample(this.data, provider, state.data, state.updatedAt)) {
            this._dirty = true;
            this.flush();
        }
    }

    async flush() {
        if (this._saving)
            return this._saving;
        if (!this._dirty)
            return;
        this._saving = this._write();
        try {
            await this._saving;
        } finally {
            this._saving = null;
        }
    }

    async _write() {
        try {
            if (GLib.mkdir_with_parents(this.file.get_parent().get_path(), 0o700) !== 0)
                throw new Error('history-directory');
            while (this._dirty) {
                this._dirty = false;
                const bytes = new GLib.Bytes(new TextEncoder().encode(JSON.stringify(this.data)));
                await new Promise((resolve, reject) => {
                    this.file.replace_contents_bytes_async(bytes, null, false,
                        Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null, (_source, result) => {
                            try { this.file.replace_contents_finish(result); resolve(); } catch (error) { reject(error); }
                        });
                });
            }
            this.error = null;
        } catch (_error) {
            this._dirty = false;
            this.error = 'No se pudo guardar el historial local.';
        }
    }
}
