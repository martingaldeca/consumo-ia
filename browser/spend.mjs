// Self-contained for chrome.scripting.executeScript.
export function inspectStudioSpend(project, text = document.body?.innerText ?? '', address = location.href) {
    const url = new URL(address);
    if (url.origin !== 'https://aistudio.google.com' || url.pathname.replace(/\/$/, '') !== '/spend' ||
        url.searchParams.get('project') !== project)
        return {error: 'studioSpendProject'};
    const clean = text.normalize('NFC').replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069]/g, '').replace(/[\u00a0\u202f]/g, ' ');
    const lines = clean.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const flat = lines.join(' ');
    if (!/(?:28\s+días|28\s+days)/i.test(flat) ||
        !/(?:Todas las claves de API|All API keys)/i.test(flat) || !/(?:Todos los modelos|All models)/i.test(flat))
        return {error: 'studioSpendPeriod'};

    // The visible card has the amount used, then "/", then the configured cap or "-".
    const capIndex = lines.findIndex(line => /^(?:límite de inversión mensual|límite de gasto mensual|monthly spend cap)/i.test(line));
    const totalIndex = lines.findIndex(line => /^(?:tu costo total|tu coste total|your total cost)/i.test(line));
    if (capIndex < 0 || totalIndex < 0 || totalIndex <= capIndex)
        return {error: 'studioSpendLoading'};

    const moneyPattern = '([A-Z]{3}|€)\\s*(-?[0-9]+(?:[., ][0-9]+)*)';
    function amount(value, unit) {
        const raw = value.trim();
        const valid = /^-?(?:\d+(?:[.,]\d{2})?|\d{1,3}(?:,\d{3})+\.\d{2}|\d{1,3}(?:\.\d{3})+,\d{2}|\d{1,3}(?: \d{3})+[.,]\d{2})$/;
        if (!valid.test(raw))
            return null;
        const decimal = /[.,]\d{2}$/.test(raw);
        const number = Number(decimal ? raw.slice(0, -3).replace(/[., ]/g, '') + '.' + raw.slice(-2) : raw);
        return Number.isFinite(number) ? {currency: unit === '€' ? 'EUR' : unit, number} : null;
    }
    const monthly = lines.slice(capIndex, totalIndex).join(' ').match(new RegExp(moneyPattern + '\\s*/'));
    const summary = lines.slice(totalIndex, totalIndex + 24).join(' ').match(new RegExp(
        '(?:Costo|Coste|Cost)\\s+' + moneyPattern + '\\s*-\\s*(?:Ahorros?|Savings|Créditos)\\s+' +
        moneyPattern + '\\s*=\\s*(?:Costo total|Coste total|Total cost)\\s+' + moneyPattern, 'i'));
    if (!monthly || !summary)
        return {error: 'studioSpendLoading'};
    const amounts = [amount(monthly[2], monthly[1]), ...[1, 3, 5].map(index => amount(summary[index + 1], summary[index]))];
    if (amounts.some(item => !item) || amounts.some(item => item.currency !== amounts[0].currency))
        return {error: 'studioSpendFormat'};
    const [month, cost, savings, net] = amounts.map(item => item.number);
    if (cost < 0 || savings < 0 || month < 0 || Math.abs(cost - savings - net) > 0.021)
        return {error: 'studioSpendFormat'};
    return {reading: {project, balances: [{currency: amounts[0].currency, monthlyCost: month,
        cost, credits: -savings, net}]}};
}
