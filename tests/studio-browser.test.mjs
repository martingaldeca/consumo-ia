import assert from 'node:assert/strict';
import {extractBillingBalance, inspectBillingBalance} from '../browser/billing.mjs';
import {syncStudioPage, billingObservation} from '../browser/sync.mjs';

const billing = 'ABC123-DEF456-012ABC';
const url = 'https://aistudio.google.com/billing?billing=' + billing;
const page = (label, value, id = billing) => [
    'Facturación de la API de Gemini', 'ID: ' + id, 'EUR 0 créditos de Google Cloud aptos',
    'Pagos', label, value, 'Ver resumen de créditos', 'EUR 50.00 agregados el 9 ago',
    'Transacciones', 'EUR 0.00',
].join('\n');
for (const [label, value, amount, currency] of [
    ['Crédito disponible', 'EUR 37.33', '37.33', 'EUR'],
    ['Crédito disponible', 'EUR\n37.33', '37.33', 'EUR'],
    ['Crédito disponibleEUR 37.33', '', '37.33', 'EUR'],
    ['Crédito disponible', '37,33 EUR', '37.33', 'EUR'],
    ['Available credit', 'USD 1,234.56', '1234.56', 'USD'],
    ['Available credits', '1.234,56 EUR', '1234.56', 'EUR'],
    ['Credit available', '€ 0,00', '0.00', 'EUR'],
    ['Crédito disponible', 'EUR -1.25', '-1.25', 'EUR'],
]) {
    assert.deepEqual(extractBillingBalance(billing, page(label, value), url), {billing, amount, currency});
}
for (const [body, address] of [
    [page('Crédito disponible', 'EUR 37.33', 'ABCDEF-123456-789ABC'), url],
    [page('Crédito disponible', 'EUR 37.33'), 'https://accounts.google.com/'],
    [page('Crédito disponible', 'EUR 37.33'), 'https://aistudio.google.com/billing?billing=ABCDEF-123456-789ABC'],
    [page('Crédito disponible', 'Cargando…'), url],
    [page('Crédito disponible', 'EUR 1,234'), url],
    [page('Transacciones', 'EUR 37.33'), url],
    [page('Crédito disponible', 'EUR 37.33') + '\nCrédito disponible\nEUR 12.00', url],
]) {
    assert.equal(extractBillingBalance(billing, body, address), null);
}
assert.deepEqual(extractBillingBalance(billing, page('Crédito disponible', 'EUR 37.33').replace('ID: ', ''), 'https://aistudio.google.com/billing'), {billing, amount: '37.33', currency: 'EUR'});
assert.equal(inspectBillingBalance(billing, page('Transacciones', 'EUR 37.33'), url).error, 'studioBrowserLabel');
assert.equal(inspectBillingBalance(billing, page('Crédito disponible', 'EUR 1,234'), url).error, 'studioBrowserFormat');
assert.equal(inspectBillingBalance(billing, page('Crédito disponible', 'EUR 37.33', 'ABCDEF-123456-789ABC'), url).error, 'studioBrowserAccount');
console.log('✓ Extrae el crédito de la cuenta correcta, no otros importes ni páginas de acceso.');

const connection = {billing, key: 'connection-key', project: 'example-project'};
const reading = {billing, amount: '37.33', currency: 'EUR'};
const tab = {id: 10, url, status: 'complete'};
function mockBrowser({result = {reading, verified: true}, connection: configured = connection, current = tab} = {}) {
    const calls = [];
    const chrome = {
        runtime: {
            async sendNativeMessage(host, message) {
                calls.push([host, message]);
                return message.op === 'config' ? {connection: configured} : {ok: true};
            },
        },
        tabs: {async get() { return current; }},
        scripting: {async executeScript({target}) {
            assert.equal(target.tabId, tab.id);
            return [{frameId: 0, result}];
        }},
    };
    return {chrome, calls};
}
{
    const {chrome, calls} = mockBrowser();
    assert.equal(await syncStudioPage(chrome, tab), true);
    assert.deepEqual(calls.map(([, message]) => message), [
        {op:'config', mode:'existing-page'},
        {op:'result', mode:'existing-page', key:connection.key, ...reading},
    ]);
}
{
    const {chrome, calls} = mockBrowser({result: {error:'studioBrowserAccount'}});
    assert.equal(await syncStudioPage(chrome, tab, {timeoutMs:0}), false);
    assert.equal(calls[1][1].error, 'studioBrowserAccount');
}
{
    const {chrome, calls} = mockBrowser({current:{...tab, url:'https://example.com/'}});
    assert.equal(await syncStudioPage(chrome, tab, {timeoutMs:0}), null);
    assert.equal(calls.length, 1);
}
{
    const {chrome, calls} = mockBrowser();
    assert.equal(await syncStudioPage(chrome, {...tab, url:'https://example.com/'}), null);
    assert.equal(calls.length, 0);
}
console.log('✓ Lee la página actual, omite otras páginas y cancela la lectura al navegar.');
const frameUrl = 'https://payments.google.com/payments/u/0/embedded_landing_page';
const embeddedPayment = 'Pagos\nCrédito disponible\nEUR 37.22\nVer resumen de créditos\nPrepagoEUR 50.00 agregados el 9 ago\nTransacciones\nEUR 37.22';
const inspected = inspectBillingBalance(billing, embeddedPayment, frameUrl, ['https://aistudio.google.com']);
assert.deepEqual(inspected.reading, {billing, amount: '37.22', currency: 'EUR'});
assert.equal(inspected.verified, false);
assert.equal(inspectBillingBalance(billing, embeddedPayment, frameUrl, ['https://example.com']).error, 'studioBrowserRoute');
assert.equal(inspectBillingBalance(billing, embeddedPayment, 'https://payments.google.com/gp/w/u/0/auth_warmup', ['https://aistudio.google.com']).error, 'studioBrowserRoute');
assert.equal(inspectBillingBalance(billing, page('Otro importe','EUR 12.34'), url).verified, true);
console.log('✓ Se lee únicamente el iframe de pagos incrustado en AI Studio; no se leen otras páginas de Google Payments.');

const mainFrame = {frameId: 0, result: {verified: true, error: 'studioBrowserLabel'}};
const paymentFrame = {frameId: 42, result: inspected};
assert.deepEqual(billingObservation([mainFrame, paymentFrame]).reading, inspected.reading);
assert.equal(billingObservation([{frameId:0, result:{error:'studioBrowserAccount'}}, paymentFrame]).error, 'studioBrowserAccount');
assert.equal(billingObservation([mainFrame, paymentFrame, {...paymentFrame, frameId:43}]).reading, undefined);
console.log('✓ Una lectura del iframe solo se acepta con la cuenta verificada en el documento superior.');
