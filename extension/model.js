export class UsageError extends Error {
    constructor(code) {
        super(code);
        this.code = code;
    }
}

export function errorMessage(code) {
    return {
        credentials: 'Conecta tu cuenta desde Ajustes.',
        unauthorized: 'El token no es válido o ha caducado.',
        keyring: 'No se pudo acceder al llavero de Ubuntu.',
        timeout: 'La consulta ha tardado demasiado.',
        network: 'No se pudo conectar con el proveedor.',
        rateLimit: 'Demasiadas consultas. Se volverá a intentar.',
        unavailable: 'El proveedor no está disponible ahora.',
        invalid: 'El proveedor devolvió datos incompletos.',
        codex: 'No se pudo consultar Codex. Revisa tu sesión.',
        claudeCredentials: 'Abre Claude Code e inicia sesión con tu suscripción.',
        claudeUnauthorized: 'La sesión de Claude ha caducado. Abre Claude Code para renovarla.',
        claudeSessions: 'No se pudo leer el uso local de Claude Code. Abre una sesión de Claude Code para registrar tokens.',
        missingBinary: 'No se encuentra CodexBar en ~/.local/bin.',
        studioProject: 'Introduce el ID del proyecto de AI Studio en Ajustes.',
        studioTable: 'Revisa la tabla de exportación de Cloud Billing en Ajustes.',
        studioGcloud: 'Instala Google Cloud CLI e inicia sesión con gcloud auth login.',
        studioMonitoringDisabled: 'Activa la API de Cloud Monitoring en el proyecto de Gemini.',
        studioMonitoringPermission: 'La cuenta necesita leer métricas en el proyecto (Monitoring Viewer y serviceusage.services.use).',
        studioCli: 'Instala el comando bq de Google Cloud CLI para consultar la facturación.',
        studioAuth: 'Renueva la sesión de la cuenta configurada con gcloud auth login.',
        studioPermission: 'La cuenta necesita leer la tabla y ejecutar consultas en el proyecto de la exportación.',
        studioBytes: 'La consulta supera el límite de lectura de 1 GiB.',
        studioQuery: 'Falló la consulta de facturación. Revisa la cuenta y la tabla en Ajustes.',
        studioBillingAccount: 'Introduce el ID de la cuenta de facturación que aparece en AI Studio.',
        studioBrowserPage: 'No se pudo leer el saldo en AI Studio. Comprueba la sesión y la cuenta de Chrome.',
        studioBrowserRoute: 'AI Studio redirigió la consulta fuera de Facturación.',
        studioBrowserAccount: 'No se pudo verificar la cuenta de facturación en la página de AI Studio.',
        studioBrowserLoading: 'La página de Facturación no terminó de cargar.',
        studioBrowserLabel: 'No se encontró el crédito disponible en Facturación.',
        studioBrowserFormat: 'No se pudo interpretar el importe del crédito disponible.',
        studioBrowserAccess: 'Chrome no permitió leer la página de Facturación; comprueba la sesión y los permisos del complemento.',
        studioSpendProject: 'AI Studio no muestra el proyecto configurado en Gasto.',
        studioSpendPeriod: 'AI Studio no muestra los últimos 28 días con todas las claves y modelos.',
        studioSpendLoading: 'No se pudieron leer los importes de Gasto en AI Studio.',
        studioSpendFormat: 'Los importes de Gasto en AI Studio no se pudieron interpretar.',
        studioSpendAccess: 'Chrome no permitió leer la página de Gasto de AI Studio.',
        activity: 'No se pudo consultar la actividad de Codex.',
        sessions: 'No se encontraron sesiones de Codex con DeepSeek en ~/.codex-deepseek.',
        unsupported: 'Esta versión de Codex no ofrece estadísticas de tokens.',
    }[code] ?? 'No se pudo actualizar el consumo.';
}

export function normalizeCodex(payload) {
    const entry = Array.isArray(payload) ? payload.find(item => item?.provider === 'codex') : null;
    if (!entry || entry.error || !entry.usage)
        throw new UsageError('codex');
    const usage = entry.usage;
    const windows = [];
    function append(id, title, value) {
        if (!value)
            return;
        if (typeof value.usedPercent !== 'number' || !Number.isFinite(value.usedPercent) || value.usedPercent < 0)
            throw new UsageError('invalid');
        const minutes = Number.isFinite(value.windowMinutes) && value.windowMinutes > 0 ? value.windowMinutes : null;
        const parsedReset = typeof value.resetsAt === 'string' ? Date.parse(value.resetsAt) : NaN;
        windows.push({
            id,
            title,
            usedPercent: value.usedPercent,
            remaining: Math.max(0, 100 - value.usedPercent),
            windowMinutes: minutes,
            resetsAt: Number.isFinite(parsedReset) ? parsedReset : null,
        });
    }
    const titleFor = (window, fallback) => {
        if (window?.windowMinutes === 10080)
            return 'Semanal';
        if (window?.windowMinutes && window.windowMinutes % 60 === 0)
            return window.windowMinutes / 60 + ' horas';
        return fallback;
    };
    append('primary', titleFor(usage.primary, 'Principal'), usage.primary);
    append('secondary', titleFor(usage.secondary, 'Secundaria'), usage.secondary);
    append('tertiary', titleFor(usage.tertiary, 'Adicional'), usage.tertiary);
    return {windows: windows.filter(window => window.windowMinutes === 10080 && window.id !== 'tertiary')};
}

export function normalizeClaude(payload) {
    if (!payload || typeof payload !== 'object' || payload.error
        || !['five_hour', 'seven_day'].some(key => Object.hasOwn(payload, key)))
        throw new UsageError('invalid');
    const windows = [];
    function append(id, title, minutes, value) {
        if (value === null || value === undefined)
            return;
        if (typeof value.utilization !== 'number' || !Number.isFinite(value.utilization) || value.utilization < 0)
            throw new UsageError('invalid');
        const reset = typeof value.resets_at === 'string' ? Date.parse(value.resets_at) : NaN;
        windows.push({id: ['five_hour', 'seven_day'].includes(id) ? id : 'extra-' + id, title, windowMinutes: minutes, usedPercent: value.utilization,
            remaining: Math.max(0, 100 - value.utilization), resetsAt: Number.isFinite(reset) ? reset : null});
    }
    for (const [id, title, minutes] of [
        ['seven_day', 'Semanal', 10080],
        ['five_hour', '5 horas', 300],
        ['seven_day_sonnet', 'Semanal · Sonnet', 10080],
        ['seven_day_opus', 'Semanal · Opus', 10080],
    ]) {
        append(id, title, minutes, payload[id]);
    }
    for (const limit of Array.isArray(payload.limits) ? payload.limits : []) {
        const model = limit?.scope?.model?.display_name;
        if (limit?.kind !== 'weekly_scoped' || typeof model !== 'string' || !model.trim())
            continue;
        const title = 'Semanal · ' + model.trim();
        if (windows.some(window => window.title.toLowerCase() === title.toLowerCase()))
            continue;
        append('seven_day_' + model.trim().toLowerCase(), title, 10080,
            {utilization: limit.percent, resets_at: limit.resets_at});
    }
    return {windows};
}

export function normalizeDeepSeek(payload) {
    if (typeof payload?.is_available !== 'boolean' || !Array.isArray(payload.balance_infos) || !payload.balance_infos.length)
        throw new UsageError('invalid');
    const amount = value => {
        if (typeof value !== 'string' || !/^-?\d+(\.\d+)?$/.test(value) || !Number.isFinite(Number(value)))
            throw new UsageError('invalid');
        return Number(value);
    };
    const balances = payload.balance_infos.map(item => {
        if (!item || typeof item.currency !== 'string' || !/^[A-Z]{3}$/.test(item.currency))
            throw new UsageError('invalid');
        return {
            currency: item.currency,
            total: amount(item.total_balance),
            paid: amount(item.topped_up_balance),
            promotional: amount(item.granted_balance),
        };
    });
    return {available: payload.is_available, balances};
}

export function weeklyWindow(data) {
    return data?.windows.find(window => window.id === 'secondary' && window.windowMinutes === 10080)
        ?? data?.windows.find(window => window.windowMinutes === 10080 && !window.id.startsWith('extra-'))
        ?? null;
}

export function indicatorWindow(data) {
    return weeklyWindow(data);
}

export function paceColor(window, now = Date.now()) {
    const red = [251, 113, 133];
    const amber = [251, 191, 36];
    const green = [74, 222, 128];
    if (window.remaining <= 0)
        return red;
    const rhythm = pace(window, now);
    if (!rhythm)
        return [91, 220, 250];
    const delta = Math.max(-5, Math.min(5, rhythm.delta));
    const from = delta < 0 ? red : amber;
    const to = delta < 0 ? amber : green;
    const ratio = delta < 0 ? (delta + 5) / 5 : delta / 5;
    return from.map((value, i) => Math.round(value + (to[i] - value) * ratio));
}

export function validDay(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
        return false;
    const date = new Date(value + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function normalizeActivity(payload) {
    if (!payload || typeof payload !== 'object')
        throw new UsageError('invalid');
    const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
    const summary = {};
    for (const key of ['lifetimeTokens', 'peakDailyTokens', 'currentStreakDays'])
        summary[key] = count(payload.summary?.[key]);
    const days = new Map();
    for (const entry of Array.isArray(payload.dailyUsageBuckets) ? payload.dailyUsageBuckets : []) {
        if (validDay(entry?.startDate) && count(entry.tokens) !== null)
            days.set(entry.startDate, {date: entry.startDate, tokens: entry.tokens});
    }
    return {summary, daily: [...days.values()].sort((a, b) => a.date.localeCompare(b.date))};
}

// Codex concede reinicios de límite canjeables; cada uno caduca por separado.
export function normalizeResetCredits(payload) {
    const summary = payload?.rateLimitResetCredits;
    if (!summary || typeof summary !== 'object')
        return null;
    const time = seconds => Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
    const credits = (Array.isArray(summary.credits) ? summary.credits : [])
        .filter(credit => credit?.status === 'available')
        .map(credit => ({grantedAt: time(credit.grantedAt), expiresAt: time(credit.expiresAt)}))
        .sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity));
    const count = Number.isSafeInteger(summary.availableCount) && summary.availableCount >= 0 ? summary.availableCount : credits.length;
    return {available: count, credits};
}

export function resetCredits(data, now = Date.now()) {
    if (!data)
        return null;
    const credits = data.credits.filter(credit => credit.expiresAt === null || credit.expiresAt > now);
    return {count: data.credits.length ? credits.length : data.available, credits};
}

export const ALL_TIME = 0;

export function periodStart(days, now = Date.now()) {
    if (days === ALL_TIME)
        return 0;
    const date = new Date(now);
    date.setUTCHours(0, 0, 0, 0);
    date.setUTCDate(date.getUTCDate() - days + 1);
    return date.getTime();
}

export function tokenPeriod(data, days, now = Date.now()) {
    let startTime = periodStart(days, now);
    const start = new Date(startTime).toISOString().slice(0, 10);
    const end = new Date(now).toISOString().slice(0, 10);
    const daily = (data?.daily ?? []).filter(day => day.date >= start && day.date <= end);
    if (days === ALL_TIME)
        startTime = daily.reduce((first, day) => Math.min(first, Date.parse(day.date + 'T00:00:00Z')), periodStart(1, now));
    if (validDay(data?.localScanThrough)) {
        const recorded = new Set(daily.map(day => day.date));
        for (let time = startTime; time <= periodStart(1, now); time += 86400000) {
            const date = new Date(time).toISOString().slice(0, 10);
            if (date <= data.localScanThrough && !recorded.has(date))
                daily.push({date, tokens: 0});
        }
        daily.sort((a, b) => a.date.localeCompare(b.date));
    }
    const dailyTotal = daily.length ? daily.reduce((sum, day) => sum + day.tokens, 0) : null;
    return {daily, start: startTime,
        total: days === ALL_TIME ? data?.summary?.lifetimeTokens ?? dailyTotal : dailyTotal,
        observedDays: daily.length, expectedDays: (periodStart(1, now) - startTime) / 86400000 + 1};
}

export function tokenTotals(data, now = Date.now()) {
    return {
        today: tokenPeriod(data, 1, now).total,
        week: tokenPeriod(data, 7, now).total,
        month: tokenPeriod(data, 30, now).total,
        lifetime: tokenPeriod(data, ALL_TIME, now).total,
    };
}

export function balanceFlow(samples, since = 0) {
    const points = (samples ?? []).filter(point => Number.isFinite(point?.total) && point.time >= since);
    let spent = 0;
    let added = 0;
    for (let index = 1; index < points.length; index++) {
        const change = points[index].total - points[index - 1].total;
        if (change < 0)
            spent -= change;
        else
            added += change;
    }
    const observed = points.length > 1;
    return {spent: observed ? spent : null, added: observed ? added : null, since: points[0]?.time ?? null, samples: points.length};
}

export function valueWindow(values, floor = null) {
    const low = values.reduce((minimum, value) => Math.min(minimum, value), Infinity);
    const high = values.reduce((maximum, value) => Math.max(maximum, value), -Infinity);
    const padding = Math.max((high - low) * 0.12, Math.abs(high) * 0.03, 0.01);
    return {minimum: floor ?? low - padding, maximum: high + padding};
}

export function quotaCeiling(highest) {
    return Math.min(100, Math.max(10, Math.ceil(highest * 1.1 / 5) * 5));
}

export function seriesWindow(points, start, now = Date.now()) {
    const first = points.at(0)?.time ?? start;
    return {start: Math.max(start, first - 600000), end: Math.max(now, first + 60000)};
}

export function number(value, compact = false) {
    if (value === null || value === undefined)
        return '—';
    return new Intl.NumberFormat('es-ES', {notation: compact ? 'compact' : 'standard', maximumFractionDigits: compact ? 1 : 0}).format(value);
}

export function pace(window, now = Date.now()) {
    if (!window?.resetsAt || !window.windowMinutes || now >= window.resetsAt)
        return null;
    const duration = window.windowMinutes * 60000;
    const idealRemaining = Math.max(0, Math.min(100, (window.resetsAt - now) * 100 / duration));
    const delta = window.remaining - idealRemaining;
    return {idealRemaining, delta, status: delta < -5 ? 'warning' : delta < 0 ? 'caution' : 'good'};
}

export function percent(value, digits = 0) {
    return new Intl.NumberFormat('es-ES', {maximumFractionDigits: digits}).format(value) + ' %';
}

export function money(value, currency, compact = false) {
    return new Intl.NumberFormat('es-ES', {
        style: 'currency', currency, currencyDisplay: compact ? 'narrowSymbol' : 'code',
        minimumFractionDigits: 2, maximumFractionDigits: Math.abs(value) > 0 && Math.abs(value) < 0.01 ? 4 : 2,
    }).format(value);
}

export function countdown(reset, now = Date.now()) {
    if (!reset)
        return 'Reinicio no disponible';
    if (reset <= now)
        return 'Pendiente de actualizar';
    const minutes = Math.ceil((reset - now) / 60000);
    const days = Math.floor(minutes / 1440);
    const hours = Math.floor(minutes % 1440 / 60);
    if (days)
        return days + ' d ' + hours + ' h';
    if (hours)
        return hours + ' h ' + minutes % 60 + ' min';
    return minutes + ' min';
}

export function age(timestamp, now = Date.now()) {
    if (!timestamp)
        return 'Sin actualizar';
    const minutes = Math.floor(Math.max(0, now - timestamp) / 60000);
    if (!minutes)
        return 'Actualizado ahora';
    if (minutes < 60)
        return 'Hace ' + minutes + ' min';
    return 'Hace ' + Math.floor(minutes / 60) + ' h';
}
