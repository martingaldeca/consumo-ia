import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {fetchStudioSpend, prepaidHistory, prepaidNotice, prepaidReading, readStudioSnapshot, studioBillingUrl, studioSpendNotice, studioSpendUrl} from './google-studio.js';
import {fetchStudioTokens, fetchStudioActivity} from './google-usage.js';
import {UsageMonitor, defaultProviders} from './monitor.js';
import {HistoryStore, claudeHistory} from './history.js';
import {Chart, Meter, COLORS, cssColor} from './charts.js';
import {ALL_TIME, age, balanceFlow, countdown, errorMessage, indicatorWindow, money, number, pace, paceColor, percent,
    periodStart, quotaCeiling, resetCredits, seriesWindow, tokenPeriod, tokenTotals, valueWindow, weeklyWindow} from './model.js';

function label(text, style = '', expand = false) {
    return new St.Label({text, style_class: style, x_expand: expand, y_align: Clutter.ActorAlign.CENTER});
}

function paragraph(text, style = '') {
    const actor = label(text, style, true);
    actor.clutter_text.line_wrap = true;
    actor.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    actor.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    return actor;
}

function row(left, right) {
    const box = new St.BoxLayout({style_class: 'ai-row', x_expand: true});
    left.x_expand = true;
    box.add_child(left);
    box.add_child(right);
    return box;
}

function action(text, callback, style = '') {
    const button = new St.Button({label: text, style_class: 'ai-control ' + style, can_focus: true});
    button.connect('clicked', callback);
    return button;
}

function openDashboard(url) {
    Gio.AppInfo.launch_default_for_uri_async(url, global.create_app_launch_context(0, -1), null, (_source, result) => {
        try { Gio.AppInfo.launch_default_for_uri_finish(result); }
        catch (_error) { Main.notify('Consumo IA', 'No se pudo abrir el navegador.'); }
    });
}

function dateLabel(time, withTime = false) {
    return new Date(time).toLocaleString('es-ES', {
        timeZone: 'UTC', day: 'numeric', month: 'short',
        ...(withTime ? {hour: '2-digit', minute: '2-digit'} : {}),
    });
}

function localDateLabel(time) {
    return new Date(time).toLocaleString('es-ES', {day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'});
}

// Los gráficos de media anchura ceden parte del margen del eje al trazado.
const COMPACT_GUTTER = 34;
const SOON_MS = 2 * 86400000;
const MAX_RESET_ROWS = 4;

export default class ConsumoIA extends Extension {
    enable() {
        this._alive = true;
        this._tab = 'summary';
        this._days = 7;
        this._charts = {};
        this._recorded = {};
        this._settings = this.getSettings();
        this._history = new HistoryStore();
        this._button = new PanelMenu.Button(0.5, 'Consumo IA');
        const panel = new St.BoxLayout({style_class: 'ai-panel', y_align: Clutter.ActorAlign.CENTER});
        panel.add_child(new St.Icon({icon_name: 'speedometer-symbolic', style_class: 'system-status-icon ai-panel-icon'}));
        const group = style => {
            const box = new St.BoxLayout({style_class: 'ai-panel-group', y_align: Clutter.ActorAlign.CENTER, visible: false});
            const parts = {
                box,
                letter: label('', 'ai-panel-letter ' + style),
                value: label('', 'ai-panel-value'),
                warning: label('', 'ai-panel-error'),
                split: label('/', 'ai-panel-separator'),
                extra: label('', 'ai-panel-value'),
            };
            parts.split.visible = parts.extra.visible = false;
            for (const actor of [parts.letter, parts.value, parts.split, parts.extra, parts.warning])
                box.add_child(actor);
            panel.add_child(box);
            return parts;
        };
        this._panelCodex = group('ai-panel-codex');
        this._panelSeparator = label('·', 'ai-panel-separator');
        this._panelSeparator.visible = false;
        panel.add_child(this._panelSeparator);
        this._panelClaude = group('ai-panel-claude');
        this._panelClaudeSeparator = label('·', 'ai-panel-separator');
        this._panelClaudeSeparator.visible = false;
        panel.add_child(this._panelClaudeSeparator);
        this._panelDeepSeek = group('ai-panel-deepseek');
        this._panelStudioSeparator = label('·', 'ai-panel-separator');
        panel.add_child(this._panelStudioSeparator);
        this._panelStudio = group('ai-studio');
        this._button.add_child(panel);
        this._button.menu.actor.add_style_class_name('ai-menu-v2');
        this._buildMenu();
        const studioProvider = fetch => cancellable => fetch(cancellable, this._settings.get_value('studio-config').deepUnpack());
        this._monitor = new UsageMonitor(() => {
            for (const provider of ['codex', 'claude', 'deepseek']) {
                const state = this._monitor.states[provider];
                if (state.updatedAt && state.updatedAt !== this._recorded[provider]) {
                    this._history.record(provider, state);
                    this._recorded[provider] = state.updatedAt;
                }
            }
            const studio = this._monitor.states.studio;
            if (studio.updatedAt && studio.updatedAt !== this._recorded.studio) {
                this._recorded.studio = studio.updatedAt;
                const config = this._settings.get_value('studio-config').deepUnpack();
                const snapshot = {...config, balances: studio.data.balances, time: studio.updatedAt, source: 'billing'};
                this._settings.set_string('studio-last-reading', JSON.stringify(snapshot));
            }
            this._render();
        }, {...defaultProviders, studio: studioProvider(fetchStudioSpend), studioTokens: studioProvider(fetchStudioTokens),
            studioActivity: studioProvider(fetchStudioActivity)});
        this._settingsSignal = this._settings.connect('changed', (_settings, key) => {
            if (key === 'executor-backup')
                return;
            if (['studio-prepay', 'studio-prepay-history', 'studio-prepay-status', 'studio-spend-status', 'studio-last-reading'].includes(key)) {
                this._render();
                return;
            }
            if (key === 'studio-config') {
                this._recorded.studio = null;
                for (const id of ['studio', 'studioTokens', 'studioActivity'])
                    this._monitor.reset(id);
            }
            this._configure();
            if (key === 'credential-revision')
                this._monitor.cancel('deepseek');
            this._render();
            this._monitor.refreshAll(key !== 'credential-revision');
        });
        this._button.menu.connect('open-state-changed', (_menu, open) => {
            if (this._clock) {
                GLib.Source.remove(this._clock);
                this._clock = 0;
            }
            if (open) {
                this._tab = 'summary';
                this._resize();
                this._render();
                this._monitor.refreshAll(true);
                this._clock = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 30, () => {
                    this._render();
                    return GLib.SOURCE_CONTINUE;
                });
            }
        });
        this._monitorSignal = Main.layoutManager.connect('monitors-changed', () => this._resize());
        Main.panel.addToStatusArea(this.uuid, this._button, 2, 'right');
        this._configure();
        this._resize();
        this._render();
        this._history.load().then(() => {
            if (this._alive) {
                this._render();
                this._monitor.refreshAll();
            }
        });
    }

    _buildMenu() {
        const menu = this._button.menu;
        const header = new St.BoxLayout({style_class: 'ai-header', x_expand: true});
        const heading = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'ai-heading'});
        heading.add_child(label('CONSUMO / IA', 'ai-title'));
        this._updated = label('Conectando…', 'ai-muted ai-small');
        heading.add_child(this._updated);
        header.add_child(heading);
        this._refreshButton = new St.Button({style_class: 'ai-icon-button', can_focus: true,
            accessible_name: 'Actualizar consumo', child: new St.Icon({icon_name: 'view-refresh-symbolic', icon_size: 17})});
        this._refreshButton.connect('clicked', () => this._monitor.refreshAll());
        header.add_child(this._refreshButton);
        menu.box.add_child(header);
        const tabs = new St.BoxLayout({style_class: 'ai-tabs', x_expand: true});
        this._tabs = {};
        for (const [id, text] of [['summary', 'Resumen'], ['activity', 'Actividad'], ['tokens', 'Tokens']]) {
            const button = action(text, () => {
                this._tab = id;
                this._render();
                this._scroll.vscroll.adjustment.value = 0;
            }, 'ai-tab');
            button.x_expand = true;
            tabs.add_child(button);
            this._tabs[id] = button;
        }
        menu.box.add_child(tabs);
        this._periodRow = new St.BoxLayout({style_class: 'ai-period-row'});
        this._periodRow.add_child(label('PERÍODO', 'ai-muted ai-eyebrow', true));
        this._periodButtons = {};
        for (const [days, text] of [[1, 'Hoy'], [7, '7 días'], [30, '30 días'], [ALL_TIME, 'Total']]) {
            const button = action(text, () => {
                this._days = days;
                this._render();
            }, 'ai-period');
            this._periodRow.add_child(button);
            this._periodButtons[days] = button;
        }
        menu.box.add_child(this._periodRow);
        this._scroll = new St.ScrollView({style_class: 'ai-scroll', hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC, overlay_scrollbars: true, x_expand: true});
        this._body = new St.BoxLayout({vertical: true, style_class: 'ai-body', x_expand: true});
        this._scroll.set_child(this._body);
        menu.box.add_child(this._scroll);
        this._connectDeepSeek = new PopupMenu.PopupImageMenuItem('Conectar DeepSeek…', 'dialog-password-symbolic');
        this._connectDeepSeek.connect('activate', () => this.openPreferences());
        menu.addMenuItem(this._connectDeepSeek);
        this._dashboard = new PopupMenu.PopupImageMenuItem('Abrir panel de DeepSeek', 'external-link-symbolic');
        this._dashboard.connect('activate', () => openDashboard('https://platform.deepseek.com/usage'));
        menu.addMenuItem(this._dashboard);
        const preferences = new PopupMenu.PopupImageMenuItem('Ajustes', 'emblem-system-symbolic');
        preferences.connect('activate', () => this.openPreferences());
        menu.addMenuItem(preferences);
    }

    _configure() {
        for (const provider of ['codex', 'claude', 'deepseek'])
            this._monitor.setEnabled(provider, this._settings.get_boolean('show-' + provider));
        const config = this._settings.get_value('studio-config').deepUnpack();
        const browserSpend = !config.table && studioBillingUrl(config.billing);
        this._monitor.setEnabled('studio', this._settings.get_boolean('show-studio') && !browserSpend);
        for (const id of ['studioTokens', 'studioActivity'])
            this._monitor.setEnabled(id, this._settings.get_boolean('show-studio'));
        this._monitor.setEnabled('activity', this._settings.get_boolean('show-codex'));
        this._monitor.setEnabled('sessions', this._settings.get_boolean('show-deepseek'));
        this._monitor.setEnabled('claudeSessions', this._settings.get_boolean('show-claude'));
        if (this._timer)
            GLib.Source.remove(this._timer);
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, this._settings.get_int('refresh-seconds'), () => {
            this._monitor.refresh('codex');
            this._monitor.refresh('claude', true);
            this._monitor.refresh('deepseek');
            this._monitor.refresh('studio', true);
            this._monitor.refresh('studioTokens', true);
            this._monitor.refresh('studioActivity', true);
            this._monitor.refresh('activity', true);
            this._monitor.refresh('sessions', true);
            this._monitor.refresh('claudeSessions', true);
            return GLib.SOURCE_CONTINUE;
        });
    }

    _resize() {
        const monitor = Main.layoutManager.findMonitorForActor(this._button) ?? Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const width = Math.max(220, Math.min(440, monitor.width / scale - 40));
        const maxHeight = Math.max(100, monitor.height / scale - 290);
        this._button.menu.box.set_style('width: ' + width + 'px;');
        this._scroll.set_style('max-height: ' + maxHeight + 'px;');
    }

    _card(title, badge, provider) {
        const card = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'ai-card ai-card-' + provider});
        card.add_child(row(label(title, 'ai-provider ai-' + provider), label(badge, 'ai-badge')));
        this._body.add_child(card);
        return card;
    }

    _columns(parent, count) {
        const box = new St.BoxLayout({x_expand: true, style_class: 'ai-columns'});
        box.layout_manager.homogeneous = true;
        parent.add_child(box);
        return Array.from({length: count}, (_value, index) => {
            const cell = new St.BoxLayout({vertical: true, x_expand: true,
                style_class: 'ai-column' + (index ? ' ai-column-divided' : '')});
            box.add_child(cell);
            return cell;
        });
    }

    _accountName(id) {
        const {claude, claudeSessions} = this._monitor.states;
        const known = [...claude.data?.accounts ?? [], ...claudeSessions.data?.accounts ?? []]
            .find(account => account.id === id && account.email);
        return known?.email ?? (id === 'default' ? 'Principal' : id);
    }

    _accountHead(cell, id) {
        const name = label(this._accountName(id), 'ai-claude ai-small');
        name.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
        cell.add_child(name);
    }

    _stateNote(card, state) {
        if (state.error)
            card.add_child(paragraph(errorMessage(state.error), 'ai-warning ai-small'));
        if (state.updatedAt)
            card.add_child(label((state.error ? 'Último dato · ' : '') + age(state.updatedAt), 'ai-muted ai-tiny'));
        else if (!state.error)
            card.add_child(label('Consultando…', 'ai-muted'));
    }

    _render() {
        if (!this._alive)
            return;
        const {codex, claude, deepseek, studio: studioState, studioTokens, studioActivity, activity, sessions, claudeSessions} = this._monitor.states;
        const studio = {...studioState, enabled: this._settings.get_boolean('show-studio')};
        const mode = this._settings.get_string('indicator-mode');
        const config = this._settings.get_value('studio-config').deepUnpack();
        const studioReading = studio.data ?? (studio.enabled
            ? readStudioSnapshot(this._settings.get_string('studio-last-reading'), config) : null);
        const prepaid = prepaidReading(this._settings.get_value('studio-prepay').deepUnpack(), config);
        const balanceNotice = prepaidNotice(config, prepaid, this._settings.get_value('studio-prepay-status').deepUnpack());
        const spendNotice = studioSpendNotice(config, studioReading, this._settings.get_value('studio-spend-status').deepUnpack());
        this._renderIndicator(codex, claude, deepseek, studio, studioReading, prepaid, balanceNotice, spendNotice, mode);
        const states = Object.values(this._monitor.states).filter(state => state.enabled);
        const busy = states.some(state => state.refreshing);
        const timestamps = [codex, claude, deepseek, studio, studioTokens, studioActivity].filter(state => state.enabled).map(state => state.updatedAt).filter(Boolean);
        this._updated.text = busy ? 'Sincronizando…' : timestamps.length ? age(Math.min(...timestamps)) : 'Tus modelos, de un vistazo';
        this._refreshButton.reactive = !busy && states.length > 0;
        this._refreshButton.opacity = busy ? 110 : 255;
        this._connectDeepSeek.visible = deepseek.enabled && ['credentials', 'unauthorized', 'keyring'].includes(deepseek.error);
        this._dashboard.visible = deepseek.enabled && ['activity', 'tokens'].includes(this._tab);
        this._periodRow.visible = ['activity', 'tokens'].includes(this._tab);
        for (const [id, button] of Object.entries(this._tabs))
            button.set_style_class_name('ai-control ai-tab' + (id === this._tab ? ' ai-selected' : ''));
        for (const [days, button] of Object.entries(this._periodButtons))
            button.set_style_class_name('ai-control ai-period' + (Number(days) === this._days ? ' ai-selected' : ''));
        const focused = Object.entries(this._charts).find(([, chart]) => global.stage.key_focus === chart);
        const selection = focused ? [focused[0], focused[1].index] : null;
        const scrollPosition = this._scroll.vscroll.adjustment.value;
        this._charts = {};
        this._body.destroy_all_children();
        if (!codex.enabled && !claude.enabled && !deepseek.enabled && !studio.enabled)
            this._body.add_child(paragraph('Activa un proveedor en Ajustes.', 'ai-muted'));
        if (this._tab === 'summary') {
            if (codex.enabled)
                this._renderCodex(codex, activity);
            if (claude.enabled)
                this._renderClaude(claude, claudeSessions);
            if (deepseek.enabled)
                this._renderDeepSeek(deepseek, sessions);
            if (studio.enabled)
                this._renderStudio(studio, studioReading, config, prepaid, balanceNotice, spendNotice);
        } else if (this._tab === 'tokens') {
            const sources = [
                {id: 'codex', title: 'Codex', state: activity},
                {id: 'claude', title: 'Claude', state: claudeSessions},
                {id: 'deepseek', title: 'DeepSeek', state: sessions},
                {id: 'studio', title: 'Google AI Studio', state: studioTokens},
            ].filter(source => source.state.enabled);
            if (sources.length)
                this._renderCombined(deepseek, sources);
            if (codex.enabled)
                this._renderTokenTotals(activity);
            if (claude.enabled)
                this._renderLocalTokens(claudeSessions, 'claude', 'Claude',
                    'Uso registrado por Claude Code en este equipo: entrada, salida y caché. No incluye Claude web, móvil ni otros equipos.');
            if (deepseek.enabled)
                this._renderLocalTokens(sessions, 'deepseek', 'DeepSeek',
                    'Contados por tus sesiones locales de Codex con DeepSeek; no incluyen otros clientes ni el gasto en dólares.');
            if (studio.enabled)
                this._renderStudioTokens(studioTokens);
            if (this._history.error)
                this._body.add_child(paragraph(this._history.error, 'ai-warning ai-small'));
        } else {
            if (codex.enabled)
                this._renderQuotaHistory('codex');
            if (claude.enabled)
                this._renderQuotaHistory('claude');
            if (deepseek.enabled)
                this._renderBalanceHistory(deepseek);
            if (studio.enabled) {
                this._renderStudioBalanceHistory(config);
                this._renderStudioActivity(studioActivity);
            }
            if (this._history.error)
                this._body.add_child(paragraph(this._history.error, 'ai-warning ai-small'));
        }
        this._scroll.vscroll.adjustment.value = scrollPosition;
        if (selection && this._charts[selection[0]]) {
            this._charts[selection[0]].select(selection[1]);
            this._charts[selection[0]].grab_key_focus();
        }
    }

    _renderIndicator(codex, claude, deepseek, studio, studioReading, prepaid, balanceNotice, spendNotice, mode) {
        const parts = [];
        const balance = deepseek.data?.balances[0] ?? null;
        for (const [id, title, letter, state, panel] of [
            ['codex', 'Codex', 'C', codex, this._panelCodex],
            ['claude', 'Claude', 'Cl', claude, this._panelClaude],
            ['deepseek', 'DeepSeek', 'D', deepseek, this._panelDeepSeek],
        ]) {
            panel.box.visible = state.enabled && ['both', id].includes(mode);
            panel.letter.text = letter;
            const window = id === 'deepseek' ? null
                : id === 'claude' ? weeklyWindow(state.data) ?? state.data?.windows[0] : indicatorWindow(state.data);
            panel.value.text = id === 'deepseek'
                ? balance ? money(balance.total, balance.currency, true) : '—'
                : window ? percent(window.remaining) : '—';
            panel.value.set_style(window ? 'color: ' + cssColor(paceColor(window)) + ';' : '');
            const others = id === 'claude' ? (state.data?.accounts ?? []).slice(1) : [];
            const otherWindows = others.map(account => weeklyWindow(account) ?? account.windows[0] ?? null);
            panel.split.visible = panel.extra.visible = others.length > 0;
            panel.extra.text = otherWindows.map(other => other ? percent(other.remaining) : '—').join(' / ');
            panel.extra.set_style(otherWindows[0] ? 'color: ' + cssColor(paceColor(otherWindows[0])) + ';' : '');
            const failed = (state.error && state.error !== 'credentials')
                || (state.data?.accounts ?? []).some(account => account.error);
            panel.warning.text = failed ? '!' : '';
            if (panel.box.visible)
                parts.push(title + ' ' + panel.value.text + (others.length ? ' / ' + panel.extra.text : '') + (panel.warning.text ? ' !' : ''));
        }
        this._panelSeparator.visible = this._panelCodex.box.visible && (this._panelClaude.box.visible || this._panelDeepSeek.box.visible);
        this._panelClaudeSeparator.visible = this._panelClaude.box.visible && this._panelDeepSeek.box.visible;
        const panel = this._panelStudio;
        panel.box.visible = studio.enabled && ['both', 'studio'].includes(mode);
        panel.letter.text = 'G';
        panel.value.text = studioReading?.balances.map(item => money(item.monthlyCost, item.currency, true)).join(' / ') || '—';
        panel.split.visible = panel.extra.visible = Boolean(prepaid);
        panel.extra.text = prepaid ? money(prepaid.amount, prepaid.currency, true) : '';
        panel.warning.text = studio.error || studioReading?.source === 'capture' || balanceNotice || spendNotice ? '!' : '';
        this._panelStudioSeparator.visible = panel.box.visible && parts.length > 0;
        if (panel.box.visible)
            parts.push('Google AI Studio, gasto del mes ' + panel.value.text + (prepaid ? ', último saldo registrado ' + panel.extra.text : ''));
        this._button.accessible_name = 'Consumo IA. ' + parts.join('. ');
    }

    _renderCodex(state, activity) {
        const card = this._card('Codex', 'SEMANAL', 'codex');
        const window = weeklyWindow(state.data);
        if (window)
            this._renderQuotaWindow(card, window);
        else if (state.data)
            card.add_child(paragraph('Cuota semanal no disponible.', 'ai-muted'));
        this._renderResetCredits(card, resetCredits(activity.data?.resetCredits));
        const today = tokenPeriod(activity.data, 1);
        if (window && today.total !== null)
            card.add_child(row(label('Tokens hoy · UTC', 'ai-muted ai-small'), label(number(today.total, true), 'ai-codex ai-mono')));
        this._stateNote(card, state);
    }

    _renderResetCredits(card, resets) {
        if (!resets)
            return;
        card.add_child(row(label('Reinicios de límite disponibles', 'ai-small'), label(String(resets.count), 'ai-codex ai-mono')));
        for (const credit of resets.credits.slice(0, MAX_RESET_ROWS)) {
            const soon = credit.expiresAt !== null && credit.expiresAt - Date.now() < SOON_MS;
            card.add_child(row(
                label(credit.expiresAt === null ? 'Sin caducidad' : 'Caduca en ' + countdown(credit.expiresAt), (soon ? 'ai-warning' : 'ai-muted') + ' ai-tiny'),
                label(credit.expiresAt === null ? '' : localDateLabel(credit.expiresAt), 'ai-muted ai-mono ai-tiny')));
        }
        if (resets.credits.length > MAX_RESET_ROWS)
            card.add_child(label('+' + (resets.credits.length - MAX_RESET_ROWS) + ' más, con caducidad posterior', 'ai-muted ai-tiny'));
    }

    _renderQuotaWindow(card, window) {
        const rhythm = pace(window);
        const color = paceColor(window);
        const value = label(percent(window.remaining, 1), 'ai-hero ai-mono');
        value.set_style('color: ' + cssColor(color) + ';');
        card.add_child(row(value, label('restante', 'ai-muted')));
        card.add_child(new Meter(window.remaining, rhythm?.idealRemaining ?? null, color));
        const resetLabel = (window.resetsAt && window.resetsAt > Date.now() ? 'Reinicia en ' : '') + countdown(window.resetsAt);
        card.add_child(row(label(percent(window.usedPercent, 1) + ' utilizado', 'ai-small'),
            label(resetLabel, 'ai-muted ai-small')));
        if (rhythm) {
            const delta = new Intl.NumberFormat('es-ES', {maximumFractionDigits: 1, signDisplay: 'always'}).format(rhythm.delta);
            const status = label(delta + ' pp', 'ai-mono ai-small');
            status.set_style('color: ' + cssColor(color) + ';');
            card.add_child(row(label('Ritmo ideal · ' + percent(rhythm.idealRemaining, 1) + ' restante', 'ai-muted ai-small'), status));
        }
    }

    _renderQuotaCell(cell, window) {
        const rhythm = pace(window);
        const color = paceColor(window);
        const value = label(percent(window.remaining, 1), 'ai-hero-compact ai-mono');
        value.set_style('color: ' + cssColor(color) + ';');
        cell.add_child(value);
        cell.add_child(new Meter(window.remaining, rhythm?.idealRemaining ?? null, color));
        cell.add_child(label(percent(window.usedPercent, 1) + ' utilizado', 'ai-small'));
        cell.add_child(label((window.resetsAt && window.resetsAt > Date.now() ? 'Reinicia en ' : '') + countdown(window.resetsAt), 'ai-muted ai-tiny'));
        if (rhythm) {
            const delta = new Intl.NumberFormat('es-ES', {maximumFractionDigits: 1, signDisplay: 'always'}).format(rhythm.delta);
            const status = label(delta + ' pp', 'ai-mono ai-tiny');
            status.set_style('color: ' + cssColor(color) + ';');
            cell.add_child(row(label('Ritmo', 'ai-muted ai-tiny'), status));
        }
    }

    _renderClaudeAccounts(state, sessions) {
        const accounts = state.data.accounts;
        const card = this._card('Claude', accounts.length + ' CUENTAS', 'claude');
        const columns = () => this._columns(card, accounts.length);
        const heads = columns();
        for (const [index, account] of accounts.entries()) {
            this._accountHead(heads[index], account.id);
            heads[index].add_child(label(account.plan?.toUpperCase() ?? 'SUSCRIPCIÓN', 'ai-badge'));
            if (account.error)
                heads[index].add_child(paragraph(errorMessage(account.error), 'ai-warning ai-tiny'));
        }
        const titles = [];
        for (const account of accounts) {
            for (const window of account.windows) {
                if (!titles.includes(window.title))
                    titles.push(window.title);
            }
        }
        for (const title of titles) {
            card.add_child(label(title, 'ai-claude ai-small'));
            const cells = columns();
            for (const [index, account] of accounts.entries()) {
                const window = account.windows.find(candidate => candidate.title === title);
                if (window)
                    this._renderQuotaCell(cells[index], window);
                else
                    cells[index].add_child(label(account.error ? '—' : 'No disponible', 'ai-muted ai-small'));
            }
        }
        const tokens = accounts.map(account => {
            const local = sessions.data?.accounts?.find(candidate => candidate.id === account.id && !candidate.error);
            return local ? tokenPeriod(local, 1).total : null;
        });
        if (tokens.some(total => total !== null)) {
            card.add_child(label('Tokens hoy · UTC', 'ai-muted ai-small'));
            const cells = columns();
            for (const [index, total] of tokens.entries())
                cells[index].add_child(label(number(total, true), 'ai-claude ai-mono'));
        }
        this._stateNote(card, state);
    }

    _renderClaude(state, sessions) {
        if (state.data?.accounts?.length > 1) {
            this._renderClaudeAccounts(state, sessions);
            return;
        }
        const card = this._card('Claude', state.data?.plan?.toUpperCase() ?? 'SUSCRIPCIÓN', 'claude');
        for (const window of state.data?.windows ?? []) {
            card.add_child(label(window.title, 'ai-claude ai-small'));
            this._renderQuotaWindow(card, window);
        }
        if (state.data && !state.data.windows.length)
            card.add_child(paragraph('Cuota de suscripción no disponible.', 'ai-muted'));
        const today = tokenPeriod(sessions.data, 1);
        if (today.total !== null)
            card.add_child(row(label('Tokens hoy · UTC', 'ai-muted ai-small'), label(number(today.total, true), 'ai-claude ai-mono')));
        this._stateNote(card, state);
    }

    _renderStudioTokens(state) {
        const card = this._card('Tokens de Google AI Studio', 'GEMINI API · UTC', 'studio');
        if (state.data) {
            const period = tokenPeriod(state.data, this._days);
            card.add_child(row(label('Tokens publicados del período', 'ai-muted ai-small'),
                label(number(period.total), 'ai-studio ai-mono')));
            for (const [key, title] of [['input', 'Entrada'], ['output', 'Salida']]) {
                const values = period.daily.map(day => day[key]).filter(value => value !== null);
                card.add_child(row(label(title, 'ai-muted ai-small'),
                    label(number(values.length ? values.reduce((a, b) => a + b, 0) : null), 'ai-mono ai-small')));
            }
            this._addTokenChart(card, 'studio-tokens', state.data, COLORS.studio);
            card.add_child(paragraph('Generación de contenido. Total reúne los datos disponibles en Cloud Monitoring de los últimos 730 días.', 'ai-muted ai-tiny'));
        }
        this._stateNote(card, state);
    }

    _renderStudioActivity(state) {
        const card = this._card('Actividad de Google AI Studio', 'PETICIONES · UTC', 'studio');
        if (state.data) {
            const start = periodStart(this._days);
            const points = state.data.daily.map(day => ({time: Date.parse(day.date + 'T12:00:00Z'), value: day.requests}))
                .filter(point => point.time >= start);
            const total = points.length ? points.reduce((sum, point) => sum + point.value, 0) : null;
            card.add_child(row(label('Peticiones a la API de Gemini', 'ai-muted ai-small'), label(number(total), 'ai-studio ai-mono')));
            const maximum = points.length ? valueWindow(points.map(point => point.value), 0).maximum : 1;
            this._addChart(card, 'studio-requests', {points, start: start || (points[0]?.time ?? periodStart(1)) - 43200000,
                end: periodStart(1) + 86400000, kind: 'bars', color: COLORS.studio, minimum: 0, maximum,
                topLabel: number(maximum, true), bottomLabel: '0',
                describe: point => dateLabel(point.time) + ' · ' + number(point.value) + ' peticiones'});
            card.add_child(paragraph('Incluye los métodos y códigos de respuesta del proyecto que registra Google. Total cubre hasta 730 días.', 'ai-muted ai-tiny'));
        }
        this._stateNote(card, state);
    }

    _renderStudio(state, reading, {project, billing, table}, prepaid, balanceNotice, spendNotice) {
        const card = this._card('Google AI Studio', 'GEMINI API', 'studio');
        const url = studioSpendUrl(project);
        if (url)
            card.add_child(label(project, 'ai-muted ai-small'));
        card.add_child(row(label('Último saldo de prepago', 'ai-muted ai-small'),
            label(prepaid ? money(prepaid.amount, prepaid.currency) : '—', 'ai-studio ai-mono')));
        if (prepaid) {
            const source = prepaid.source === 'browser' ? 'Leído en Facturación' : 'Lectura manual de Facturación';
            card.add_child(label(source + ' · ' + localDateLabel(prepaid.time), 'ai-muted ai-tiny'));
        }
        if (balanceNotice)
            card.add_child(paragraph(balanceNotice, 'ai-warning ai-small'));
        for (const item of reading?.balances ?? []) {
            card.add_child(row(label('Gasto del mes · antes de créditos', 'ai-muted ai-small'),
                label(money(item.monthlyCost, item.currency), 'ai-studio ai-mono')));
            for (const [title, value] of [['Coste · 28 días', item.cost], ['Créditos · 28 días', item.credits],
                ['Total neto · 28 días', item.net]])
                card.add_child(row(label(title, 'ai-muted ai-small'), label(money(value, item.currency), 'ai-mono ai-small')));
        }
        if (reading && !reading.balances.length)
            card.add_child(paragraph('Sin cargos de Gemini registrados en la exportación para este período.', 'ai-muted ai-small'));
        if (reading?.time) {
            const origin = reading.source === 'browser' ? 'Leído en Gasto' :
                reading.source === 'capture' ? 'Captura de AI Studio' : 'Última lectura guardada';
            card.add_child(label(origin + ' · ' + localDateLabel(reading.time), 'ai-muted ai-small'));
        }
        if (!table && studioBillingUrl(billing)) {
            if (spendNotice)
                card.add_child(paragraph(spendNotice, 'ai-warning ai-small'));
        } else {
            this._stateNote(card, state);
        }
        if (url)
            card.add_child(action('Abrir gasto en AI Studio', () => openDashboard(url)));
        card.add_child(action('Ver saldo en Facturación', () => openDashboard(studioBillingUrl(billing) ?? 'https://aistudio.google.com/billing')));
    }

    _renderDeepSeek(state, sessions) {
        const card = this._card('DeepSeek', 'API', 'deepseek');
        for (const balance of state.data?.balances ?? []) {
            card.add_child(row(label(money(balance.total, balance.currency), 'ai-hero ai-mono ai-deepseek'), label('saldo', 'ai-muted')));
            const details = new St.BoxLayout({style_class: 'ai-stats', x_expand: true});
            for (const [title, value] of [['Pagado', balance.paid], ['Promocional', balance.promotional]]) {
                const stat = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'ai-stat'});
                stat.add_child(label(title, 'ai-muted ai-small'));
                stat.add_child(label(money(value, balance.currency), 'ai-mono ai-small'));
                details.add_child(stat);
            }
            card.add_child(details);
        }
        if (state.data && !state.data.available)
            card.add_child(paragraph('Saldo no disponible para llamadas.', 'ai-warning ai-small'));
        if (sessions.data)
            card.add_child(row(label('Tokens hoy · UTC', 'ai-muted ai-small'),
                label(number(tokenTotals(sessions.data).today, true), 'ai-mono ai-small ai-deepseek')));
        if (sessions.error)
            card.add_child(paragraph(errorMessage(sessions.error), 'ai-warning ai-small'));
        this._stateNote(card, state);
    }

    _addChart(card, id, options) {
        if (!options.points.length) {
            card.add_child(paragraph('Todavía no hay datos para este período.', 'ai-muted ai-small'));
            return;
        }
        const detail = label('', 'ai-mono ai-chart-detail ai-small');
        const chart = new Chart({...options, onSelect: text => { detail.text = text; }});
        this._charts[id] = chart;
        card.add_child(chart);
        card.add_child(row(label(dateLabel(options.start), 'ai-muted ai-tiny'), label(dateLabel(options.end - 1), 'ai-muted ai-tiny')));
        card.add_child(detail);
    }

    _tile(title, value, style = '') {
        const tile = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'ai-stat'});
        tile.add_child(label(title, 'ai-muted ai-tiny'));
        tile.add_child(label(value, 'ai-stat-value ' + style));
        return tile;
    }

    _amount(value, suffix, compact = true) {
        return value === null || value === undefined ? '—' : number(value, compact) + ' ' + suffix;
    }

    _tokenGrid(card, totals, style, compact = false) {
        const grid = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'ai-totals'});
        const amount = value => compact ? number(value, true) : this._amount(value, 'tokens');
        for (const [title, value] of [['Hoy', totals.today], ['7 días', totals.week], ['30 días', totals.month]])
            grid.add_child(row(label(title, 'ai-muted ai-small'), label(amount(value), 'ai-mono ai-small')));
        grid.add_child(row(label(compact ? 'Acumulado' : 'Acumulado total', 'ai-muted ai-small'), label(amount(totals.lifetime), 'ai-mono ai-small ' + style)));
        card.add_child(grid);
    }

    _tokenFrame(periods) {
        const values = periods.flatMap(period => period.daily.map(day => day.tokens));
        return {start: Math.min(...periods.map(period => period.start)), maximum: valueWindow(values.length ? values : [0], 0).maximum};
    }

    // `frame` permite que varias columnas compartan período y escala.
    _addTokenChart(card, id, data, color, compact = false, frame = null) {
        const period = tokenPeriod(data, this._days);
        const {start, maximum} = frame ?? this._tokenFrame([period]);
        this._addChart(card, id, {
            points: period.daily.map(day => ({time: Date.parse(day.date + 'T12:00:00Z'), value: day.tokens})),
            start, end: periodStart(1) + 86400000,
            color, kind: 'bars', minimum: 0, maximum,
            topLabel: number(maximum, true), bottomLabel: '0',
            ...(compact ? {gutter: COMPACT_GUTTER} : {}),
            describe: point => dateLabel(point.time) + ' · ' + (compact ? number(point.value, true) : number(point.value) + ' tokens'),
        });
    }

    _renderCombined(deepseek, sources) {
        const badge = sources.map(source => source.id.toUpperCase()).join(' · ');
        const card = this._card(sources.length > 1 ? 'En conjunto' : 'Consumo del período', badge, 'mixed');
        const tiles = new St.BoxLayout({style_class: 'ai-stats', x_expand: true, vertical: sources.length > 2});
        const periods = sources.map(source => tokenPeriod(source.state.data, this._days));
        for (const [index, source] of sources.entries())
            tiles.add_child(this._tile('TOKENS DE ' + source.title.toUpperCase() + (this._days === ALL_TIME ? ' · TOTAL' : ' · PERÍODO'),
                number(periods[index].total, true), 'ai-' + source.id));
        card.add_child(tiles);
        const balance = deepseek.data?.balances[0] ?? null;
        const currency = balance?.currency ?? 'USD';
        const flow = deepseek.enabled
            ? balanceFlow(this._history.data.balances.filter(point => point.currency === currency), periodStart(this._days))
            : null;
        if (sources.length > 1) {
            const total = periods.some(period => period.total === null) ? null : periods.reduce((sum, period) => sum + period.total, 0);
            card.add_child(row(label(this._days === ALL_TIME ? 'En conjunto · total' : 'En conjunto · período', 'ai-muted ai-small'), label(this._amount(total, 'tokens'), 'ai-mono ai-small ai-mixed')));
        }
        for (const source of sources)
            card.add_child(row(label(source.title + ' · acumulado registrado', 'ai-muted ai-small'),
                label(this._amount(source.state.data?.summary.lifetimeTokens, 'tokens'), 'ai-mono ai-small ai-' + source.id)));
        if (deepseek.enabled) {
            card.add_child(row(label('DeepSeek · gastado en el período', 'ai-muted ai-small'),
                label(flow.spent === null ? '—' : money(flow.spent, currency), 'ai-mono ai-small ai-deepseek')));
            if (flow.added > 0)
                card.add_child(row(label('DeepSeek · recargado en el período', 'ai-muted ai-small'),
                    label(money(flow.added, currency), 'ai-mono ai-small ai-deepseek')));
            card.add_child(row(label('DeepSeek · saldo actual', 'ai-muted ai-small'),
                label(balance ? money(balance.total, currency) : '—', 'ai-mono ai-small ai-deepseek')));
            card.add_child(paragraph('Los tokens de DeepSeek provienen de tus sesiones locales de Codex; el gasto, de las bajadas de saldo del historial.', 'ai-muted ai-tiny'));
            if (flow.spent === null)
                card.add_child(paragraph('Todavía no hay dos muestras de saldo en este período.', 'ai-muted ai-tiny'));
        }
        for (const state of [...sources.map(source => source.state), ...(deepseek.enabled ? [deepseek] : [])]) {
            if (state.error)
                card.add_child(paragraph(errorMessage(state.error), 'ai-warning ai-small'));
        }
    }

    _renderTokenTotals(state) {
        const card = this._card('Tokens de Codex', 'ACUMULADO · UTC', 'codex');
        if (state.data) {
            const period = tokenPeriod(state.data, this._days);
            card.add_child(row(label(number(period.total, true), 'ai-hero ai-mono ai-codex'), label(this._days === ALL_TIME ? 'tokens totales' : 'tokens del período', 'ai-muted ai-small')));
            if (period.observedDays < period.expectedDays)
                card.add_child(label(period.observedDays + ' de ' + period.expectedDays + ' días con datos', 'ai-muted ai-small'));
            this._tokenGrid(card, tokenTotals(state.data), 'ai-codex');
            this._addTokenChart(card, 'tokens', state.data, COLORS.codex);
            if (this._days === ALL_TIME)
                card.add_child(paragraph('El total incluye el acumulado publicado por tu cuenta; las barras muestran el desglose diario disponible.', 'ai-muted ai-tiny'));
            card.add_child(row(label('Pico diario', 'ai-muted ai-small'), label(this._amount(state.data.summary.peakDailyTokens, 'tokens'), 'ai-mono ai-small')));
            card.add_child(row(label('Racha actual', 'ai-muted ai-small'), label(this._amount(state.data.summary.currentStreakDays, 'días', false), 'ai-mono ai-small')));
            card.add_child(label('Días agrupados en UTC', 'ai-muted ai-tiny'));
        }
        this._stateNote(card, state);
    }

    _renderLocalTokens(state, provider, title, description) {
        const style = 'ai-' + provider;
        const card = this._card('Tokens de ' + title, 'SESIONES LOCALES · UTC', provider);
        if (state.data?.accounts?.length > 1) {
            this._renderAccountTokens(card, state.data, style);
            card.add_child(paragraph(description + ' Las barras de las cuentas comparten escala.', 'ai-muted ai-tiny'));
        } else if (state.data) {
            const period = tokenPeriod(state.data, this._days);
            card.add_child(row(label(number(period.total, true), 'ai-hero ai-mono ' + style), label(this._days === ALL_TIME ? 'tokens totales' : 'tokens del período', 'ai-muted ai-small')));
            if (period.observedDays < period.expectedDays)
                card.add_child(label(period.observedDays + ' de ' + period.expectedDays + ' días con datos', 'ai-muted ai-small'));
            this._tokenGrid(card, tokenTotals(state.data), style);
            this._addTokenChart(card, provider + '-tokens', state.data, COLORS[provider]);
            card.add_child(row(label('Pico diario', 'ai-muted ai-small'), label(this._amount(state.data.summary.peakDailyTokens, 'tokens'), 'ai-mono ai-small')));
            card.add_child(paragraph(description, 'ai-muted ai-tiny'));
        }
        this._stateNote(card, state);
    }

    // Una columna por cuenta: tokens del período, totales, barras diarias y pico, alineados por fila.
    _renderAccountTokens(card, data, style) {
        const accounts = data.accounts;
        const columns = () => this._columns(card, accounts.length);
        const fill = render => {
            const cells = columns();
            for (const [index, account] of accounts.entries()) {
                if (!account.error)
                    render(cells[index], account);
            }
        };
        const heads = columns();
        for (const [index, account] of accounts.entries()) {
            this._accountHead(heads[index], account.id);
            if (account.error)
                heads[index].add_child(paragraph(errorMessage(account.error), 'ai-warning ai-tiny'));
        }
        fill((cell, account) => {
            const period = tokenPeriod(account, this._days);
            cell.add_child(label(number(period.total, true), 'ai-hero-compact ai-mono ' + style));
            cell.add_child(label(this._days === ALL_TIME ? 'tokens totales' : 'tokens del período', 'ai-muted ai-tiny'));
            if (period.observedDays < period.expectedDays)
                cell.add_child(label(period.observedDays + ' de ' + period.expectedDays + ' días con datos', 'ai-muted ai-tiny'));
        });
        fill((cell, account) => this._tokenGrid(cell, tokenTotals(account), style, true));
        const frame = this._tokenFrame(accounts.filter(account => !account.error).map(account => tokenPeriod(account, this._days)));
        fill((cell, account) => this._addTokenChart(cell, 'claude-tokens-' + account.id, account, COLORS.claude, true, frame));
        fill((cell, account) => cell.add_child(row(label('Pico diario', 'ai-muted ai-small'),
            label(number(account.summary.peakDailyTokens, true), 'ai-mono ai-small'))));
        card.add_child(row(label('Suma de las cuentas · ' + (this._days === ALL_TIME ? 'total' : 'período'), 'ai-muted ai-small'),
            label(this._amount(tokenPeriod(data, this._days).total, 'tokens'), 'ai-mono ai-small ' + style)));
    }

    _claudeHistories() {
        const current = this._monitor.states.claude.data?.accounts?.map(account => account.id);
        const ids = current ?? ['default', ...Object.keys(this._history.data.claudeAccounts)];
        return ids.map(id => ({id, samples: claudeHistory(this._history.data, id)}));
    }

    _renderQuotaHistory(provider) {
        const card = this._card('Evolución de cuota', provider.toUpperCase(), provider);
        const period = periodStart(this._days);
        const series = (provider === 'claude' ? this._claudeHistories() : [{id: provider, samples: this._history.data.quota}])
            .map(entry => ({...entry, points: entry.samples.filter(point => point.time >= period).map(point => ({...point, value: point.used}))}));
        const split = series.length > 1;
        // Las cuentas comparten escala y período para que las columnas sean comparables.
        const all = series.flatMap(entry => entry.points).sort((a, b) => a.time - b.time);
        const maximum = quotaCeiling(all.reduce((highest, point) => Math.max(highest, point.value), 0));
        const heads = split ? this._columns(card, series.length) : [];
        const cells = split ? this._columns(card, series.length) : [card];
        for (const [index, entry] of series.entries()) {
            if (split)
                this._accountHead(heads[index], entry.id);
            this._addChart(cells[index], provider + '-quota' + (split ? '-' + entry.id : ''), {...seriesWindow(all, period),
                points: entry.points, color: COLORS[provider], minimum: 0, maximum,
                topLabel: percent(maximum), bottomLabel: percent(0), ...(split ? {gutter: COMPACT_GUTTER} : {}),
                describe: point => dateLabel(point.time, true) + (split ? '' : ' UTC') + ' · ' + percent(point.value, 1) + (split ? '' : ' usado')});
        }
        card.add_child(paragraph((split ? 'Porcentaje semanal usado por cuenta, con la misma escala y horas en UTC. ' : 'La escala se ajusta a lo observado. ')
            + 'Los trazos continuos son muestras seguidas y los discontinuos, huecos sin observaciones.', 'ai-muted ai-tiny'));
    }

    _addBalanceChart(card, id, points, period, currency, color) {
        const {minimum, maximum} = valueWindow(points.length ? points.map(point => point.value) : [0]);
        this._addChart(card, id, {...seriesWindow(points, period), points, color, minimum, maximum,
            topLabel: money(maximum, currency, true), bottomLabel: money(minimum, currency, true), fill: false,
            describe: point => dateLabel(point.time, true) + ' UTC · ' + money(point.value, currency)});
    }

    _renderStudioBalanceHistory(config) {
        const period = periodStart(this._days);
        const samples = prepaidHistory(this._settings, config).filter(point => point.time >= period);
        if (!samples.length) {
            const card = this._card('Evolución de saldo', 'GOOGLE AI STUDIO', 'studio');
            card.add_child(paragraph('Sin lecturas de prepago en este período.', 'ai-muted ai-small'));
            return;
        }
        for (const currency of new Set(samples.map(point => point.currency))) {
            const card = this._card('Evolución de saldo', 'GOOGLE AI STUDIO · ' + currency, 'studio');
            const points = samples.filter(point => point.currency === currency).map(({time, amount}) => ({time, value: amount}));
            this._addBalanceChart(card, 'studio-balance-' + currency, points, period, currency, COLORS.studio);
            card.add_child(paragraph(points.length === 1 ? 'Una lectura de prepago en este período.' :
                'Saldo de prepago en cada lectura de Facturación.', 'ai-muted ai-tiny'));
        }
    }

    _renderBalanceHistory(state) {
        const period = periodStart(this._days);
        const samples = this._history.data.balances.filter(point => point.time >= period);
        const currencies = [...new Set([...(state.data?.balances.map(balance => balance.currency) ?? []), ...samples.map(point => point.currency)])];
        for (const currency of currencies.length ? currencies : ['USD']) {
            const card = this._card('Evolución de saldo', 'DEEPSEEK · ' + currency, 'deepseek');
            const points = samples.filter(point => point.currency === currency).map(point => ({...point, value: point.total}));
            this._addBalanceChart(card, 'balance-' + currency, points, period, currency, COLORS.deepseek);
            card.add_child(paragraph('Registrado desde esta actualización. Las variaciones pueden incluir consumo y recargas.', 'ai-muted ai-tiny'));
            this._stateNote(card, state);
        }
    }

    disable() {
        this._alive = false;
        this._monitor?.dispose();
        this._history?.flush();
        for (const key of ['_timer', '_clock']) {
            if (this[key])
                GLib.Source.remove(this[key]);
            this[key] = 0;
        }
        if (this._monitorSignal)
            Main.layoutManager.disconnect(this._monitorSignal);
        this._monitorSignal = 0;
        if (this._settingsSignal)
            this._settings.disconnect(this._settingsSignal);
        this._settingsSignal = 0;
        this._button?.destroy();
        for (const key of ['_button', '_monitor', '_history', '_settings', '_charts', '_body', '_tabs',
            '_periodButtons', '_periodRow', '_panelCodex', '_panelClaude', '_panelDeepSeek', '_panelStudio', '_panelStudioSeparator', '_panelSeparator', '_panelClaudeSeparator', '_updated', '_scroll',
            '_refreshButton', '_dashboard', '_connectDeepSeek'])
            this[key] = null;
    }
}
