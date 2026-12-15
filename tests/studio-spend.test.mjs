import assert from 'node:assert/strict';
import {inspectStudioSpend} from '../browser/spend.mjs';
const project = 'example-project';
const url = 'https://aistudio.google.com/spend?project=' + project;
const fixture = [
    'Gasto de la API de Gemini', 'Nivel 1', 'Project', 'Example',
    'Límite de inversión mensualExperimental', 'EUR4.29', '/', '-',
    'Pueden producirse excedentes durante la latencia de alrededor de 10 minutos.',
    '28 días', 'Todas las claves de API', 'Todos los modelos', 'Tu costo total',
    'November 14 - December 11, 2026', 'Costo', '€8.55', '-', 'Ahorro', '€1.69', '=', 'Costo total', '€6.86',
    'Costo total', 'El nombre y el valor de cada serie de datos.',
].join('\n');
const expected = {project, balances: [{currency: 'EUR', monthlyCost: 4.29, cost: 8.55, credits: -1.69, net: 6.86}]};
assert.deepEqual(inspectStudioSpend(project, fixture, url).reading, expected);
assert.equal(inspectStudioSpend(project, fixture, url.replace(project, 'wrong-project')).error, 'studioSpendProject');
assert.equal(inspectStudioSpend(project, fixture.replace('28 días', '7 días'), url).error, 'studioSpendPeriod');
assert.equal(inspectStudioSpend(project, fixture.replace('Todos los modelos', 'Gemini 3.8'), url).error, 'studioSpendPeriod');
assert.equal(inspectStudioSpend(project, fixture.replace('€6.86', '€99.00'), url).error, 'studioSpendFormat');
assert.equal(inspectStudioSpend(project, fixture.replace('EUR4.29', 'EUR0.00'), url).reading.balances[0].monthlyCost, 0);
const translated = fixture.replace('Límite de inversión mensualExperimental', 'Monthly spend capExperimental')
    .replace('28 días','28 days').replace('Todas las claves de API','All API keys').replace('Todos los modelos','All models')
    .replace('Tu costo total','Your total cost').replace(/^Costo$/m,'Cost').replace('Ahorro','Savings').replace(/^Costo total$/gm,'Total cost');
assert.deepEqual(inspectStudioSpend(project, translated, url).reading, expected);
console.log('✓ Gasto real de AI Studio: mensual, periodo de 28 días, créditos y total, validación de proyecto y filtros.');
