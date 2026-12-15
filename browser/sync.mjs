import {inspectBillingBalance} from './billing.mjs';
import {inspectStudioSpend} from './spend.mjs';

const host = 'com.consumo_ia.studio';
const mode = 'existing-page';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let pendingWrite = Promise.resolve();

export function billingObservation(frames) {
    const main = frames.find(frame => frame.frameId === 0)?.result;
    if (!main?.verified)
        return {error: main?.error ?? 'studioBrowserAccount'};
    if (main.reading)
        return {reading: main.reading};
    const readings = frames.filter(frame => frame.frameId !== 0 && frame.result?.reading).map(frame => frame.result.reading);
    return readings.length === 1 ? {reading: readings[0]} : {error: main.error ?? 'studioBrowserLabel'};
}

const sources = {
    '/billing': {func: inspectBillingBalance, args: ({billing}) => [billing], allFrames: true,
        accepts: (url, {billing}) => !url.searchParams.get('billing') || url.searchParams.get('billing').toUpperCase() === billing,
        observation: billingObservation, message: ({key, billing}) => ({op: 'result', key, billing}),
        loading: 'studioBrowserLoading', access: 'studioBrowserAccess'},
    '/spend': {func: inspectStudioSpend, args: ({project}) => [project], allFrames: false,
        accepts: (url, {project}) => Boolean(project) && url.searchParams.get('project') === project,
        observation: frames => frames[0]?.result ?? {error: 'studioSpendLoading'},
        message: ({key, billing, project}) => ({op: 'spend', key, billing, project}),
        loading: 'studioSpendLoading', access: 'studioSpendAccess'},
};

export function studioPage(address) {
    if (!address || !URL.canParse(address))
        return null;
    const url = new URL(address);
    const route = url.pathname.replace(/\/$/, '');
    return url.origin === 'https://aistudio.google.com' && Object.hasOwn(sources, route) ? url : null;
}

async function currentTab(browser, tab) {
    try {
        const current = await browser.tabs.get(tab.id);
        return current.url === tab.url ? current : null;
    } catch {
        return null;
    }
}

async function readPage(browser, tab, source, connection, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let observation = {error: source.loading};
    do {
        const current = await currentTab(browser, tab);
        if (!current)
            return null;
        if (current.status === 'complete') {
            try {
                const frames = await browser.scripting.executeScript({
                    target: {tabId: tab.id, allFrames: source.allFrames}, func: source.func, args: source.args(connection),
                });
                observation = source.observation(frames);
                if (observation.reading)
                    return observation;
            } catch {
                observation = {error: source.access};
            }
        }
        const remaining = deadline - Date.now();
        if (remaining > 0)
            await delay(Math.min(750, remaining));
    } while (Date.now() < deadline);
    return observation;
}

export async function syncStudioPage(browser, tab, {timeoutMs = 25000} = {}) {
    const url = studioPage(tab.url);
    if (!url || tab.id === undefined)
        return null;
    const source = sources[url.pathname.replace(/\/$/, '')];
    const {connection} = await browser.runtime.sendNativeMessage(host, {op: 'config', mode});
    if (!connection || !source.accepts(url, connection))
        return null;
    const observation = await readPage(browser, tab, source, connection, timeoutMs);
    if (!observation)
        return null;
    const write = pendingWrite.then(async () => {
        if (!await currentTab(browser, tab))
            return null;
        const result = await browser.runtime.sendNativeMessage(host, {mode, ...source.message(connection),
            ...(observation.reading ?? {error: observation.error})});
        return Boolean(observation.reading && result.ok);
    });
    pendingWrite = write.catch(() => {});
    return write;
}
