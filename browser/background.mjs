import {studioPage, syncStudioPage} from './sync.mjs';

const reading = new Map();

async function refresh(tab) {
    if (!studioPage(tab.url) || reading.get(tab.id)?.url === tab.url)
        return;
    reading.set(tab.id, tab);
    try {
        const ok = await syncStudioPage(chrome, tab);
        if (ok === null)
            return;
        await chrome.action.setBadgeText({tabId: tab.id, text: ok ? '' : '!'});
        await chrome.action.setTitle({tabId: tab.id, title: ok ? 'Consumo IA · Lectura guardada' : 'Consumo IA · No se pudo leer esta página'});
    } catch {
        try {
            await chrome.action.setBadgeText({tabId: tab.id, text: '!'});
        } catch {
            // The tab may have closed during the read.
        }
    } finally {
        if (reading.get(tab.id) === tab)
            reading.delete(tab.id);
    }
}

chrome.tabs.onUpdated.addListener((_id, change, tab) => {
    if (tab.status === 'complete' && (change.status === 'complete' || change.url))
        void refresh(tab);
});
chrome.action.onClicked.addListener(tab => { void refresh(tab); });
