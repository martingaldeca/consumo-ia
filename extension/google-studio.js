import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {UsageError, errorMessage} from './model.js';

const projectId = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;

export function studioSpendUrl(project) {
    return projectId.test(project ?? '') ? 'https://aistudio.google.com/spend?project=' + project : null;
}

export function studioBillingUrl(billing) {
    return /^[A-F0-9]{6}(?:-[A-F0-9]{6}){2}$/.test(billing ?? '')
        ? 'https://aistudio.google.com/billing?billing=' + billing : null;
}

function samePrepaidConnection(saved, config) {
    return saved.project === config.project && (saved.account ?? '') === (config.account ?? '') &&
        (saved.billing ?? '') === (config.billing ?? '');
}

export function prepaidReading(saved, config) {
    if (!studioSpendUrl(config.project) || !samePrepaidConnection(saved, config))
        return null;
    const time = Date.parse(saved.date);
    const amount = Number(saved.amount);
    if (!/^-?\d+(?:\.\d+)?$/.test(saved.amount ?? '') || !Number.isFinite(amount) ||
        !/^[A-Z]{3}$/.test(saved.currency ?? '') || !Number.isFinite(time))
        return null;
    return {amount, currency: saved.currency, time, source: saved.source === 'browser' ? 'browser' : 'manual'};
}

export function prepaidConnectionKey({project, account, billing}) {
    const identity = [project, account ?? ''];
    if (billing)
        identity.push(billing);
    return GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, JSON.stringify(identity), -1);
}

function withPrepaidReading(entries, reading) {
    if (!reading)
        return entries;
    const {time, amount, currency} = reading;
    const others = entries.filter(([stamp, , unit]) => stamp !== time || unit !== currency);
    return [...others, [time, amount, currency]].sort(([a], [b]) => a - b);
}

export function prepaidHistory(settings, config) {
    const current = prepaidReading(settings.get_value('studio-prepay').deepUnpack(), config);
    const archive = settings.get_value('studio-prepay-history').deepUnpack();
    return withPrepaidReading(archive[prepaidConnectionKey(config)] ?? [], current)
        .map(([time, amount, currency]) => ({time, amount, currency}));
}

function shouldArchive(entries, previous, next) {
    if (previous.source !== 'browser' || next?.source !== 'browser' ||
        previous.amount !== next.amount || previous.currency !== next.currency)
        return true;
    // Keep balance changes and at least one reading per UTC day, not every identical poll.
    const day = time => new Date(time).toISOString().slice(0, 10);
    const last = entries.at(-1);
    return !last || last[1] !== previous.amount || last[2] !== previous.currency || day(last[0]) !== day(previous.time);
}

// Archive the previous reading before replacing it, including when GNOME Shell is inactive.
export function savePrepaidReading(settings, saved) {
    const previous = settings.get_value('studio-prepay').deepUnpack();
    const reading = prepaidReading(previous, previous);
    if (reading) {
        const archive = settings.get_value('studio-prepay-history').deepUnpack();
        const key = prepaidConnectionKey(previous);
        const next = samePrepaidConnection(previous, saved) ? prepaidReading(saved, saved) : null;
        if (shouldArchive(archive[key] ?? [], reading, next)) {
            archive[key] = withPrepaidReading(archive[key] ?? [], reading);
            if (!settings.set_value('studio-prepay-history', new GLib.Variant('a{sa(xds)}', archive)))
                return false;
        }
    }
    return settings.set_value('studio-prepay', new GLib.Variant('a{ss}', saved));
}

export function saveStudioConfig(settings, config) {
    const previous = settings.get_value('studio-config').deepUnpack();
    if (!previous.billing && studioBillingUrl(config.billing) &&
        samePrepaidConnection(previous, {...config, billing: ''})) {
        // The first explicit billing account binding retains the readings for this project.
        const archive = settings.get_value('studio-prepay-history').deepUnpack();
        const key = prepaidConnectionKey(config);
        const legacy = archive[prepaidConnectionKey(previous)] ?? [];
        if (!archive[key] && legacy.length) {
            archive[key] = legacy;
            if (!settings.set_value('studio-prepay-history', new GLib.Variant('a{sa(xds)}', archive)))
                return false;
        }
        const saved = settings.get_value('studio-prepay').deepUnpack();
        if (prepaidReading(saved, previous) && !settings.set_value('studio-prepay', new GLib.Variant('a{ss}', {...saved, billing: config.billing})))
            return false;
    }
    return settings.set_value('studio-config', new GLib.Variant('a{ss}', config));
}

export function prepaidNotice(config, reading, status) {
    if (!studioBillingUrl(config.billing))
        return 'Configura la cuenta de Facturación en Ajustes para activar la lectura automática.';
    if (status.mode === 'existing-page' && status.key === prepaidConnectionKey(config) && status.error)
        return errorMessage(status.error);
    if (reading?.source !== 'browser')
        return 'Visita Facturación en Chrome con el complemento activo para guardar el saldo.';
    return null;
}

export function studioSpendNotice(config, reading, status) {
    if (config.table || !studioBillingUrl(config.billing))
        return null;
    if (status.mode === 'existing-page' && status.key === prepaidConnectionKey(config) && status.error)
        return errorMessage(status.error);
    if (reading?.source !== 'browser')
        return 'Visita Gasto en Chrome con el complemento activo para guardar los importes.';
    return null;
}

export function billingQuery({project, table}) {
    if (!studioSpendUrl(project))
        throw new UsageError('studioProject');
    const [billingProject, dataset, tableId, ...extra] = (table ?? '').split('.');
    if (!projectId.test(billingProject ?? '') || !/^[A-Za-z0-9_]+$/.test(dataset ?? '') ||
        !/^gcp_billing_export_(resource_)?v1_[A-Za-z0-9_]+$/.test(tableId ?? '') || extra.length)
        throw new UsageError('studioTable');

    // Keep the project as a query parameter. Only a validated export table can be an identifier.
    const sql = `WITH charges AS (
        SELECT DATE(usage_start_time, 'America/Los_Angeles') AS day, currency,
            CAST(cost AS NUMERIC) AS cost,
            IFNULL((SELECT SUM(CAST(c.amount AS NUMERIC)) FROM UNNEST(credits) c), 0) AS credits
        FROM \`${table}\`
        WHERE project.id = @studio_project AND service.id = 'AEFD-7695-64FA'
            AND usage_start_time >= TIMESTAMP(LEAST(
                DATE_TRUNC(CURRENT_DATE('America/Los_Angeles'), MONTH),
                DATE_SUB(CURRENT_DATE('America/Los_Angeles'), INTERVAL 27 DAY)), 'America/Los_Angeles')
            AND usage_start_time <= CURRENT_TIMESTAMP()
    )
    SELECT currency,
        SUM(IF(day >= DATE_TRUNC(CURRENT_DATE('America/Los_Angeles'), MONTH), cost, 0)) AS monthlyCost,
        SUM(IF(day >= DATE_SUB(CURRENT_DATE('America/Los_Angeles'), INTERVAL 27 DAY), cost, 0)) AS cost,
        SUM(IF(day >= DATE_SUB(CURRENT_DATE('America/Los_Angeles'), INTERVAL 27 DAY), credits, 0)) AS credits
    FROM charges GROUP BY currency ORDER BY currency`;
    return ['bq', '--bigqueryrc=/dev/null', '--headless', '--quiet', '--format=json', '--project_id=' + billingProject, 'query',
        '--use_legacy_sql=false', '--maximum_bytes_billed=1073741824', '--parameter=studio_project:STRING:' + project, sql];
}

export function parseStudioSpend(stdout) {
    let rows;
    try {
        rows = JSON.parse(stdout);
    } catch (_error) {
        throw new UsageError('invalid');
    }
    if (!Array.isArray(rows))
        throw new UsageError('invalid');
    return rows.map(row => {
        if (!/^[A-Z]{3}$/.test(row?.currency ?? ''))
            throw new UsageError('invalid');
        const amounts = ['monthlyCost', 'cost', 'credits'].map(key => {
            const value = row[key];
            if (!['number', 'string'].includes(typeof value) || String(value).trim() === '' || !Number.isFinite(Number(value)))
                throw new UsageError('invalid');
            return Number(value);
        });
        const [monthlyCost, cost, credits] = amounts;
        return {currency: row.currency, monthlyCost, cost, credits, net: cost + credits};
    });
}

export function parseBrowserSpend(balances) {
    if (!Array.isArray(balances) || balances.length !== 1)
        throw new UsageError('invalid');
    const [item] = parseStudioSpend(JSON.stringify(balances));
    const net = balances[0].net;
    if (typeof net !== 'number' || !Number.isFinite(net) || item.monthlyCost < 0 ||
        item.cost < 0 || item.credits > 0 || Math.abs(item.net - net) > 0.021)
        throw new UsageError('invalid');
    return [{...item, net}];
}

// Keep a dated reading available across logins, scoped to the connection that supplied it.
export function readStudioSnapshot(json, config) {
    try {
        const saved = JSON.parse(json);
        if (!studioSpendUrl(config.project) || saved.project !== config.project ||
            (saved.account ?? '') !== (config.account ?? '') || (saved.table ?? '') !== (config.table ?? '') ||
            !['billing', 'capture'].includes(saved.source) || !Number.isFinite(saved.time) || saved.time <= 0)
            return null;
        if (saved.automatic === true && saved.source === 'capture') {
            if (!samePrepaidConnection(saved, config))
                return null;
            return {balances: parseBrowserSpend(saved.balances), time: saved.time, source: 'browser'};
        }
        return {balances: parseStudioSpend(JSON.stringify(saved.balances)), time: saved.time, source: saved.source};
    } catch (_error) {
        return null;
    }
}

function queryError(output) {
    if (/reauth|gcloud auth login|invalid_grant|no active account|refreshing.*credentials/i.test(output))
        return 'studioAuth';
    if (/access denied|permission|forbidden/i.test(output))
        return 'studioPermission';
    if (/not found: (dataset|table|project)/i.test(output))
        return 'studioTable';
    if (/maximum bytes billed|exceeded limit for bytes billed/i.test(output))
        return 'studioBytes';
    return 'studioQuery';
}

export async function fetchStudioSpend(cancellable, config) {
    const argv = billingQuery(config);
    if (!GLib.find_program_in_path('bq'))
        throw new UsageError('studioCli');
    if (cancellable.is_cancelled())
        throw new UsageError('timeout');
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE});
    launcher.setenv('CLOUDSDK_CORE_DISABLE_PROMPTS', '1', true);
    if (config.account)
        launcher.setenv('CLOUDSDK_CORE_ACCOUNT', config.account, true);
    const process = launcher.spawnv(argv);
    const cancelId = cancellable.connect(() => process.force_exit());
    try {
        const [stdout, stderr] = await new Promise((resolve, reject) => {
            process.communicate_utf8_async(null, cancellable, (_source, result) => {
                try { resolve(process.communicate_utf8_finish(result).slice(1)); } catch (error) { reject(error); }
            });
        });
        if (!process.get_successful())
            throw new UsageError(queryError(stdout + '\n' + stderr));
        return {project: config.project, balances: parseStudioSpend(stdout)};
    } finally {
        if (cancelId)
            cancellable.disconnect(cancelId);
    }
}
