import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {UsageError} from './model.js';

const projectId = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;

export function studioSpendUrl(project) {
    return projectId.test(project ?? '') ? 'https://aistudio.google.com/spend?project=' + project : null;
}

export function prepaidReading(saved, config) {
    if (!studioSpendUrl(config.project) || saved.project !== config.project || (saved.account ?? '') !== (config.account ?? ''))
        return null;
    const time = Date.parse(saved.date);
    const amount = Number(saved.amount);
    if (!/^-?\d+(?:\.\d+)?$/.test(saved.amount ?? '') || !Number.isFinite(amount) ||
        !/^[A-Z]{3}$/.test(saved.currency ?? '') || !Number.isFinite(time))
        return null;
    return {amount, currency: saved.currency, time};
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

// Keep a dated reading available across logins, scoped to the connection that supplied it.
export function readStudioSnapshot(json, config) {
    try {
        const saved = JSON.parse(json);
        if (!studioSpendUrl(config.project) || saved.project !== config.project ||
            (saved.account ?? '') !== (config.account ?? '') || (saved.table ?? '') !== (config.table ?? '') ||
            !['billing', 'capture'].includes(saved.source) || !Number.isFinite(saved.time) || saved.time <= 0)
            return null;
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
