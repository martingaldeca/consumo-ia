import {billingQuery, parseStudioSpend, readStudioSnapshot, studioSpendUrl} from '../extension/google-studio.js';

function assert(value) {
    if (!value)
        throw new Error('Assertion failed');
}
function rejects(run, code) {
    try { run(); } catch (error) { assert(error.code === code); return; }
    throw new Error('Se esperaba un error: ' + code);
}

const project = 'example-project';
const table = 'example-export.billing.gcp_billing_export_v1_ABC_DEF';
const argv = billingQuery({project, table});
assert(argv.includes('--project_id=example-export') && argv.includes('--parameter=studio_project:STRING:' + project));
assert(argv.at(-1).includes('project.id = @studio_project') && argv.at(-1).includes('AEFD-7695-64FA'));
assert(studioSpendUrl(project).endsWith('project=' + project));
assert(studioSpendUrl('invalid/path') === null);
rejects(() => billingQuery({project: '', table}), 'studioProject');
for (const invalid of ['', table + '.other', table + '` --', 'example-export.data.other'])
    rejects(() => billingQuery({project, table: invalid}), 'studioTable');
const parse = data => parseStudioSpend(JSON.stringify(data));
const [amount] = parse([{currency: 'EUR', monthlyCost: '0', cost: '12.30', credits: '-1.10'}]);
assert(amount.monthlyCost === 0 && Math.abs(amount.net - 11.2) < 1e-8);
assert(parse([]).length === 0);
for (const invalid of [{}, [null], [{currency: 'USD', monthlyCost: null, cost: '', credits: '0'}]])
    rejects(() => parse(invalid), 'invalid');
print('✓ Google AI Studio valida la configuración y distingue importes, créditos, ceros y ausencia de filas.');

const config = {project, table, account: 'reader@example.com'};
const snapshot = JSON.stringify({...config, balances: [amount], time: 1000, source: 'capture'});
assert(readStudioSnapshot(snapshot, config).balances[0].monthlyCost === 0);
for (const key of ['project', 'account', 'table'])
    assert(readStudioSnapshot(snapshot, {...config, [key]: 'other'}) === null);
assert(readStudioSnapshot('{', config) === null);
