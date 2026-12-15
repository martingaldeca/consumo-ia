import GLib from 'gi://GLib';
import {parseBrowserSpend, prepaidConnectionKey, prepaidReading, savePrepaidReading, studioBillingUrl, studioSpendUrl} from './google-studio.js';

const browserErrors = new Set(['studioBrowserPage', 'studioBrowserRoute', 'studioBrowserAccount',
    'studioBrowserLoading', 'studioBrowserLabel', 'studioBrowserFormat', 'studioBrowserAccess']);

function readConnection(settings) {
    const config = settings.get_value('studio-config').deepUnpack();
    return settings.get_boolean('show-studio') && studioSpendUrl(config.project) && studioBillingUrl(config.billing)
        ? config : null;
}

function saveStatus(settings, setting, key, now, error = '') {
    return settings.set_value(setting, new GLib.Variant('a{ss}', {
        key, error, date: new Date(now).toISOString(), mode: 'existing-page',
    }));
}

const spendErrors = new Set(['studioSpendProject', 'studioSpendPeriod', 'studioSpendLoading',
    'studioSpendFormat', 'studioSpendAccess']);

function saveSpend(settings, config, message, key, now) {
    if (config.table || config.project !== message.project)
        return {ok: false};
    if (message.error)
        return {ok: spendErrors.has(message.error) && Boolean(saveStatus(settings, 'studio-spend-status', key, now, message.error))};
    let balances;
    try {
        balances = parseBrowserSpend(message.balances);
    } catch (_error) {
        return {ok: false};
    }
    // Keep the legacy capture discriminator for a running Shell using an older version.
    // New versions recognise automatic browser readings and display the exact published net.
    const snapshot = {...config, time: now, source: 'capture', automatic: true, balances};
    if (!settings.set_string('studio-last-reading', JSON.stringify(snapshot)))
        return {ok: false};
    return {ok: Boolean(saveStatus(settings, 'studio-spend-status', key, now))};
}

// The browser receives only the billing account, the project and an opaque connection identifier.
export function studioBridgeRequest(settings, message, now = Date.now()) {
    // Older companions create a tab after receiving a connection. Withhold it even before Chrome reloads.
    if (message?.mode !== 'existing-page')
        return message?.op === 'config' ? {connection: null} : {ok: false};
    const config = readConnection(settings);
    const key = config ? prepaidConnectionKey(config) : null;
    if (message?.op === 'config')
        return {connection: config ? {billing: config.billing, project: config.table ? null : config.project, key} : null};
    if (!config || message?.key !== key || message.billing !== config.billing)
        return {ok: false};
    if (message.op === 'spend')
        return saveSpend(settings, config, message, key, now);
    if (message.op !== 'result')
        return {ok: false};
    if (message.error)
        return {ok: browserErrors.has(message.error) && Boolean(saveStatus(settings, 'studio-prepay-status', key, now, message.error))};
    if (typeof message.amount !== 'string' || message.amount.length > 30 || typeof message.currency !== 'string')
        return {ok: false};
    const saved = {project: config.project, account: config.account ?? '', billing: config.billing,
        amount: message.amount, currency: message.currency, date: new Date(now).toISOString(), source: 'browser'};
    if (!prepaidReading(saved, config) || !savePrepaidReading(settings, saved))
        return {ok: false};
    return {ok: Boolean(saveStatus(settings, 'studio-prepay-status', key, now))};
}
