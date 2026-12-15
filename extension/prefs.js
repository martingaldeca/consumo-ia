import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {errorMessage, money, UsageError} from './model.js';
import {fetchDeepSeek, resolveDeepSeekToken, storeToken} from './providers.js';
import {billingQuery, prepaidNotice, prepaidReading, savePrepaidReading, saveStudioConfig, studioBillingUrl, studioSpendUrl} from './google-studio.js';

function addStudioSettings(page, settings, window) {
    const group = new Adw.PreferencesGroup({title: 'Google AI Studio',
        description: 'Chrome lee el saldo y el gasto cuando visitas AI Studio. Cloud Monitoring publica la actividad y los tokens. BigQuery permite consultar el gasto en segundo plano.'});
    page.add(group);
    const config = settings.get_value('studio-config').deepUnpack();
    const fields = {};
    for (const [key, title] of [['project', 'ID del proyecto de AI Studio'], ['account', 'Correo de gcloud (opcional)'],
        ['billing', 'ID de la cuenta de facturación'], ['table', 'Tabla de facturación (proyecto.dataset.tabla)']]) {
        fields[key] = new Adw.EntryRow({title, text: config[key] ?? ''});
        group.add(fields[key]);
    }
    const row = new Adw.ActionRow({title: 'Aplicar configuración',
        subtitle: 'El ID de facturación vincula la cuenta con el complemento de Chrome. La tabla de BigQuery es opcional.'});
    const save = new Gtk.Button({label: 'Guardar', valign: Gtk.Align.CENTER});
    row.add_suffix(save);
    group.add(row);
    save.connect('clicked', () => {
        const values = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.text.trim()]));
        values.billing = values.billing.toUpperCase();
        try {
            if (values.table)
                billingQuery(values);
            else if (!studioSpendUrl(values.project))
                throw new UsageError('studioProject');
            if (values.billing && !studioBillingUrl(values.billing))
                throw new UsageError('studioBillingAccount');
            if (!saveStudioConfig(settings, values))
                throw new UsageError('unavailable');
            settings.set_boolean('show-studio', true);
            window.add_toast(new Adw.Toast({title: 'Proyecto de Google AI Studio guardado'}));
        } catch (error) {
            window.add_toast(new Adw.Toast({title: errorMessage(error.code)}));
        }
    });
}

function addPrepaidSettings(page, settings, window) {
    const group = new Adw.PreferencesGroup({title: 'Prepago de Google AI Studio',
        description: 'El complemento de Chrome lee el crédito disponible al visitar Facturación. También puedes registrar una lectura manual.'});
    page.add(group);
    const amount = new Adw.EntryRow({title: 'Crédito disponible'});
    const currency = new Adw.EntryRow({title: 'Moneda (EUR, USD…)'});
    group.add(amount);
    group.add(currency);
    const row = new Adw.ActionRow({title: 'Última lectura de Facturación'});
    const save = new Gtk.Button({label: 'Registrar saldo', valign: Gtk.Align.CENTER});
    row.add_suffix(save);
    group.add(row);
    const refresh = () => {
        const config = settings.get_value('studio-config').deepUnpack();
        const saved = prepaidReading(settings.get_value('studio-prepay').deepUnpack(), config);
        amount.text = saved ? String(saved.amount).replace('.', ',') : '';
        currency.text = saved?.currency ?? 'EUR';
        const notice = prepaidNotice(config, saved, settings.get_value('studio-prepay-status').deepUnpack());
        row.subtitle = [saved ? (saved.source === 'browser' ? 'Automática' : 'Manual') + ' · ' + new Date(saved.time).toLocaleString('es-ES') :
            config.project ?? 'Guarda primero el proyecto.', notice].filter(Boolean).join('\n');
        save.sensitive = Boolean(studioSpendUrl(config.project));
    };
    refresh();
    const signals = ['studio-config', 'studio-prepay', 'studio-prepay-status'].map(key => settings.connect('changed::' + key, refresh));
    window.connect('close-request', () => { signals.forEach(id => settings.disconnect(id)); return false; });
    save.connect('clicked', () => {
        const {project, account, billing} = settings.get_value('studio-config').deepUnpack();
        const saved = {project, account: account ?? '', billing: billing ?? '', amount: amount.text.trim().replace(',', '.'),
            currency: currency.text.trim().toUpperCase(), date: new Date().toISOString(), source: 'manual'};
        if (!prepaidReading(saved, saved)) {
            window.add_toast(new Adw.Toast({title: 'Introduce un importe y una moneda de tres letras.'}));
            return;
        }
        const stored = savePrepaidReading(settings, saved);
        window.add_toast(new Adw.Toast({title: stored ? 'Saldo de prepago registrado' : 'No se pudo guardar la lectura de saldo'}));
    });
}

export default class ConsumoIAPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const cancellable = new Gio.Cancellable();
        let closed = false;
        let request = null;
        let timeout = 0;
        window.set_default_size(570, 690);
        const page = new Adw.PreferencesPage({title: 'Consumo IA', icon_name: 'speedometer-symbolic'});
        window.add(page);

        const providers = new Adw.PreferencesGroup({title: 'Tus proveedores', description: 'Consulta tus cuotas y saldo desde la barra superior.'});
        page.add(providers);
        for (const [id, title, subtitle] of [
            ['codex', 'Codex', 'Usa tu sesión actual de CodexBar.'],
            ['claude', 'Claude', 'Usa tu sesión local de Claude Code y las de ~/.claude-&lt;nombre&gt;.'],
            ['deepseek', 'DeepSeek', 'Saldo de tu cuenta de API.'],
            ['studio', 'Google AI Studio', 'Gasto del proyecto de Gemini.'],
        ]) {
            const row = new Adw.SwitchRow({title, subtitle});
            settings.bind('show-' + id, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            providers.add(row);
        }

        const appearance = new Adw.PreferencesGroup({title: 'Barra y actualización', description: 'Panel oscuro tipo IDE. Claude se actualiza cada 5 minutos y los tokens, cada 15 minutos.'});
        page.add(appearance);
        const modes = ['both', 'codex', 'claude', 'deepseek', 'studio', 'icon'];
        const indicator = new Adw.ComboRow({title: 'Mostrar en la barra',
            model: Gtk.StringList.new(['Todos los proveedores', 'Solo Codex', 'Solo Claude', 'Solo DeepSeek', 'Solo Google AI Studio', 'Solo icono']),
            selected: modes.indexOf(settings.get_string('indicator-mode'))});
        indicator.connect('notify::selected', () => settings.set_string('indicator-mode', modes[indicator.selected]));
        appearance.add(indicator);
        const intervals = [30, 60, 300];
        const interval = new Adw.ComboRow({title: 'Actualizar cada',
            model: Gtk.StringList.new(['30 segundos', '1 minuto', '5 minutos']),
            selected: Math.max(0, intervals.indexOf(settings.get_int('refresh-seconds')))});
        interval.connect('notify::selected', () => settings.set_int('refresh-seconds', intervals[interval.selected]));
        appearance.add(interval);

        const history = new Adw.PreferencesGroup({title: 'Actividad e historial',
            description: 'Tokens diarios de tu cuenta de Codex. Cuota y saldo registrados cada 5 minutos mientras la extensión está activa, durante 30 días. Los días de actividad se agrupan en UTC.'});
        page.add(history);

        addStudioSettings(page, settings, window);
        addPrepaidSettings(page, settings, window);

        const connection = new Adw.PreferencesGroup({title: 'Conectar DeepSeek',
            description: 'El token se guarda en el llavero de Ubuntu. Puedes usar el mismo que utilizas con Codex.'});
        page.add(connection);
        const token = new Adw.PasswordEntryRow({title: 'Token de API'});
        connection.add(token);
        const status = new Adw.ActionRow({title: 'Comprobando conexión guardada…',
            subtitle: 'Introduce el token y pulsa Guardar y comprobar.'});
        const save = new Gtk.Button({label: 'Guardar y comprobar', valign: Gtk.Align.CENTER, css_classes: ['suggested-action'], sensitive: false});
        status.add_suffix(save);
        connection.add(status);
        token.connect('notify::text', () => {
            save.sensitive = token.text.trim().length > 0 && !request;
        });
        const saveCredential = async () => {
            let value = token.text.trim();
            if (!value || request || closed)
                return;
            request = new Gio.Cancellable();
            const current = request;
            let timedOut = false;
            let stored = false;
            token.sensitive = false;
            save.sensitive = false;
            status.title = 'Comprobando token…';
            status.subtitle = 'Consultando el saldo de DeepSeek.';
            timeout = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 25, () => {
                timeout = 0;
                timedOut = true;
                current.cancel();
                return GLib.SOURCE_REMOVE;
            });
            try {
                const data = await fetchDeepSeek(current, value);
                if (closed)
                    return;
                if (timeout) {
                    GLib.Source.remove(timeout);
                    timeout = 0;
                }
                status.title = 'Guardando en el llavero…';
                await storeToken(value, current);
                stored = true;
                settings.set_int('credential-revision', (settings.get_int('credential-revision') + 1) % 2147483647);
                if (closed)
                    return;
                token.text = '';
                status.title = 'DeepSeek conectado';
                status.subtitle = 'Saldo: ' + data.balances.map(balance => money(balance.total, balance.currency)).join(' · ');
                window.add_toast(new Adw.Toast({title: 'Token guardado en el llavero de Ubuntu'}));
            } catch (error) {
                if (!closed) {
                    status.title = stored ? 'Token guardado' : 'No se ha guardado el token';
                    status.subtitle = errorMessage(timedOut ? 'timeout' : error.code);
                }
            } finally {
                value = null;
                if (timeout)
                    GLib.Source.remove(timeout);
                timeout = 0;
                request = null;
                if (!closed) {
                    token.sensitive = true;
                    save.sensitive = token.text.trim().length > 0;
                }
            }
        };
        save.connect('clicked', saveCredential);
        token.connect('apply', saveCredential);
        resolveDeepSeekToken(cancellable).then(value => {
            if (!closed && !request) {
                status.title = value ? 'Hay un token guardado' : 'Sin token guardado';
                status.subtitle = value ? 'Para actualizarlo, introduce otro token válido.' : 'Introduce el token y pulsa Guardar y comprobar.';
            }
        }).catch(() => {
            if (!closed && !request) {
                status.title = 'Llavero no disponible';
                status.subtitle = errorMessage('keyring');
            }
        });
        window.connect('close-request', () => {
            closed = true;
            cancellable.cancel();
            request?.cancel();
            if (timeout)
                GLib.Source.remove(timeout);
            timeout = 0;
            token.text = '';
            return false;
        });
    }
}
