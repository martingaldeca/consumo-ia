import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';
import {UsageError, periodStart} from './model.js';
import {studioSpendUrl} from './google-studio.js';

const dayMs = 86400000;
const gemini = 'generativelanguage.googleapis.com/';
const requestFilter = 'metric.type="serviceruntime.googleapis.com/api/request_count" AND resource.type="consumed_api" AND resource.labels.service="generativelanguage.googleapis.com"';
const outputFilter = 'metric.type="' + gemini + 'generate_content_usage_output_token_count"';
// A separate per-user series can count the same input again. Select only project-level minute limits.
const inputs = ['free_tier', 'paid_tier', 'paid_tier_2', 'paid_tier_3'].map(tier =>
    'metric.type="' + gemini + 'quota/generate_content_' + tier + '_input_token_count/usage" ' +
    'AND metric.labels.limit_name = monitoring.regex.full_match(".*PerMinute(-.*)?")');

async function gcloudToken(args, cancellable) {
    cancellable.set_error_if_cancelled();
    const process = Gio.Subprocess.new(['gcloud', 'auth', ...args, '--quiet'],
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
    const id = cancellable.connect(() => process.force_exit());
    try {
        const stdout = await new Promise((resolve, reject) => {
            process.communicate_utf8_async(null, cancellable, (_source, result) => {
                try { resolve(process.communicate_utf8_finish(result)[1]); } catch (error) { reject(error); }
            });
        });
        if (!process.get_successful() || !stdout.trim())
            throw new UsageError('studioAuth');
        return stdout.trim();
    } finally {
        if (id)
            cancellable.disconnect(id);
    }
}

async function authenticatedJson(session, message, token, cancellable) {
    message.set_flags(Soup.MessageFlags.NO_REDIRECT);
    message.request_headers.append('Authorization', 'Bearer ' + token);
    const bytes = await new Promise((resolve, reject) => {
        session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable, (_source, result) => {
            try { resolve(session.send_and_read_finish(result)); } catch (error) { reject(error); }
        });
    });
    try { return JSON.parse(new TextDecoder().decode(bytes.get_data())); }
    catch (_error) { throw new UsageError('invalid'); }
}

async function accessToken(account, session, cancellable) {
    if (!GLib.find_program_in_path('gcloud'))
        throw new UsageError('studioGcloud');
    const args = ['print-access-token'];
    if (account)
        args.push('--account=' + account);
    try {
        return await gcloudToken(args, cancellable);
    } catch (error) {
        if (error.code !== 'studioAuth' || !account || cancellable.is_cancelled())
            throw error;
    }

    // Application Default Credentials are independent of the CLI login. Verify their identity
    // before using them for a connection explicitly scoped to a Google account.
    const token = await gcloudToken(['application-default', 'print-access-token'], cancellable);
    const userInfo = Soup.Message.new('GET', 'https://www.googleapis.com/oauth2/v2/userinfo');
    const identity = await authenticatedJson(session, userInfo, token, cancellable);
    if (userInfo.status_code !== 200 || typeof identity?.email !== 'string' || identity.email.toLowerCase() !== account.toLowerCase())
        throw new UsageError('studioAuth');
    return token;
}

async function getPage(session, url, params, token, project, cancellable) {
    const message = Soup.Message.new_from_encoded_form('GET', url, Soup.form_encode_hash(params));
    message.request_headers.append('x-goog-user-project', project);
    const payload = await authenticatedJson(session, message, token, cancellable);
    if (message.status_code === 401)
        throw new UsageError('studioAuth');
    if (message.status_code === 403)
        throw new UsageError(payload.error?.details?.some(item => item.reason === 'SERVICE_DISABLED')
            ? 'studioMonitoringDisabled' : 'studioMonitoringPermission');
    if (message.status_code === 429)
        throw new UsageError('rateLimit');
    if (message.status_code !== 200 || payload.executionErrors?.length || payload.unreachable?.length)
        throw new UsageError('unavailable');
    return payload;
}

export function addMetricPoints(totals, series) {
    for (const {points} of series) {
        if (!Array.isArray(points))
            throw new UsageError('invalid');
        for (const {interval, value} of points) {
            const start = Date.parse(interval?.startTime);
            const end = Date.parse(interval?.endTime);
            const count = Number(value?.int64Value);
            if (start % dayMs !== 0 || end - start !== dayMs || !/^\d+$/.test(value?.int64Value ?? '') || !Number.isSafeInteger(count))
                throw new UsageError('invalid');
            const date = new Date(start).toISOString().slice(0, 10);
            totals.set(date, (totals.get(date) ?? 0) + count);
        }
    }
}

async function readMetrics(config, cancellable, filters) {
    if (!studioSpendUrl(config.project))
        throw new UsageError('studioProject');
    const session = new Soup.Session({timeout: 15});
    const url = 'https://monitoring.googleapis.com/v3/projects/' + config.project + '/timeSeries';
    // Monitoring aligns backwards from endTime. Tomorrow's midnight includes today's partial UTC day.
    const end = periodStart(1) + dayMs;
    try {
        const token = await accessToken(config.account, session, cancellable);
        return await Promise.all(filters.map(async filter => {
            const params = {filter: 'project="' + config.project + '" AND ' + filter,
                'interval.startTime': new Date(end - 730 * dayMs).toISOString(), 'interval.endTime': new Date(end).toISOString(),
                view: 'FULL',
                'aggregation.alignmentPeriod': '86400s', 'aggregation.perSeriesAligner': 'ALIGN_SUM',
                'aggregation.crossSeriesReducer': 'REDUCE_SUM'};
            const totals = new Map();
            do {
                const page = await getPage(session, url, params, token, config.project, cancellable);
                addMetricPoints(totals, page.timeSeries ?? []);
                params.pageToken = page.nextPageToken;
            } while (params.pageToken);
            return totals;
        }));
    } finally {
        session.abort();
    }
}

export function studioTokenTotals(output, inputTiers) {
    const input = new Map();
    for (const tier of inputTiers) {
        for (const [date, count] of tier)
            input.set(date, (input.get(date) ?? 0) + count);
    }
    const dates = [...new Set([...input.keys(), ...output.keys()])].sort();
    const daily = dates.map(date => ({date, input: input.get(date) ?? null, output: output.get(date) ?? null,
        tokens: (input.get(date) ?? 0) + (output.get(date) ?? 0)}));
    return {daily, summary: {lifetimeTokens: daily.length ? daily.reduce((sum, day) => sum + day.tokens, 0) : null}};
}

export async function fetchStudioTokens(cancellable, config) {
    const [output, ...inputTiers] = await readMetrics(config, cancellable, [outputFilter, ...inputs]);
    return studioTokenTotals(output, inputTiers);
}

export async function fetchStudioActivity(cancellable, config) {
    const [totals] = await readMetrics(config, cancellable, [requestFilter]);
    return {daily: [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([date, requests]) => ({date, requests}))};
}
