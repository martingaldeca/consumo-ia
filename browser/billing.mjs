// Self-contained because Chrome executes this function in the isolated world of the billing tab.
export function inspectBillingBalance(billing, text, address = location.href, ancestors) {
    const url = new URL(address);
    const selected = url.searchParams.get('billing');
    const embedded = url.origin === 'https://payments.google.com' &&
        /^\/payments\/u\/\d+\/embedded_landing_page\/?$/.test(url.pathname);
    const parentOrigins = ancestors ?? (typeof location === 'undefined' ? [] : Array.from(location.ancestorOrigins ?? []));
    if (embedded ? parentOrigins.at(-1) !== 'https://aistudio.google.com' :
        url.origin !== 'https://aistudio.google.com' || url.pathname.replace(/\/$/, '') !== '/billing')
        return {error: 'studioBrowserRoute'};
    if ((!embedded && selected && selected.toUpperCase() !== billing) || !/^[A-F0-9]{6}(?:-[A-F0-9]{6}){2}$/.test(billing))
        return {error: 'studioBrowserAccount'};
    // Read the DOM only after validating the route. In particular, never read Google Payments authentication frames.
    const clean = (text ?? document.body?.innerText ?? '').normalize('NFC').replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069]/g, '').replace(/[\u00a0\u202f]/g, ' ');
    const lines = clean.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    if (!lines.length)
        return {error: 'studioBrowserLoading'};
    // Google may omit the ID prefix or drop the query parameter after its own navigation.
    // The expected account still has to be explicitly present in the rendered document.
    const ids = [...new Set(lines.join(' ').match(/\b[A-F0-9]{6}(?:-[A-F0-9]{6}){2}\b/ig)?.map(id => id.toUpperCase()) ?? [])];
    if (!embedded && (!ids.includes(billing) || ids.some(id => id !== billing)))
        return {error: 'studioBrowserAccount'};
    const readings = [];
    let labelFound = false;
    for (let i = 0; i < lines.length; i++) {
        const label = lines[i].match(/^(?:crédito disponible|available credits?|credit available)(?:\s*:\s*|\s*|$)(.*)$/i);
        if (!label)
            continue;
        labelFound = true;
        let value = label[1] || lines[i + 1] || '';
        if (!label[1] && /^([A-Z]{3}|€)$/.test(value))
            value += ' ' + (lines[i + 2] || '');
        const prefix = value.match(/^([A-Z]{3}|€)\s*(-?[\d., ]+)$/);
        const suffix = value.match(/^(-?[\d., ]+)\s*([A-Z]{3}|€)$/);
        if (!prefix && !suffix)
            continue;
        const unit = prefix?.[1] ?? suffix[2];
        const currency = unit === '€' ? 'EUR' : unit;
        const raw = (prefix?.[2] ?? suffix[1]).trim();
        const format = /^(?:-?\d+(?:[.,]\d{2})?|-?\d{1,3}(?:,\d{3})+\.\d{2}|-?\d{1,3}(?:\.\d{3})+,\d{2}|-?\d{1,3}(?: \d{3})+[.,]\d{2})$/;
        if (!format.test(raw))
            continue;
        const decimal = /[.,]\d{2}$/.test(raw);
        const amount = decimal ? raw.slice(0, -3).replace(/[., ]/g, '') + '.' + raw.slice(-2) : raw;
        if (Number.isFinite(Number(amount)))
            readings.push({billing, amount, currency});
    }
    if (readings.length === 1)
        return {reading: readings[0], verified: !embedded};
    return {error: !labelFound ? 'studioBrowserLabel' : 'studioBrowserFormat', verified: !embedded};
}

export function extractBillingBalance(billing, text, address) {
    return inspectBillingBalance(billing, text, address).reading ?? null;
}
