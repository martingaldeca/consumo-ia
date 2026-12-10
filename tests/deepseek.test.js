import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {readToken, readDeepSeekClientToken, resolveDeepSeekToken} from '../extension/providers.js';
import {UsageError} from '../extension/model.js';

const loop = new GLib.MainLoop(null, false);
const directory = GLib.dir_make_tmp('consumo-ia-deepseek-test-XXXXXX');
const keyFile = GLib.build_filenamev([directory, 'api_key']);
const file = Gio.File.new_for_path(keyFile);
let failure = null;
let passed = 0;
function assert(value) {
    if (!value)
        throw new Error('Assertion failed');
}
async function test(name, run) {
    await run();
    passed++;
    print('✓ ' + name);
}
async function run() {
    const cancellable = new Gio.Cancellable();
    await test('El llavero renueva una conexión rota antes de reintentar', async () => {
        let calls = 0;
        let resets = 0;
        const value = await readToken(cancellable, async () => {
            if (++calls === 1)
                throw new UsageError('keyring');
            return 'fake-keyring';
        }, () => resets++);
        assert(value === 'fake-keyring' && calls === 2 && resets === 1);
    });
    await test('Se reutiliza la clave privada del cliente local sin modificarla', async () => {
        file.replace_contents('fake-local\n', null, false, Gio.FileCreateFlags.PRIVATE, null);
        assert(await readDeepSeekClientToken(cancellable, {keyFile, environmentToken: null}) === 'fake-local');
        assert(await readDeepSeekClientToken(cancellable, {keyFile, environmentToken: 'fake-env'}) === 'fake-env');
        assert(new TextDecoder().decode(file.load_contents(null)[1]) === 'fake-local\n');
    });
    await test('La credencial guardada tiene prioridad sobre la del cliente', async () => {
        const value = await resolveDeepSeekToken(cancellable, {
            lookup: async () => 'fake-keyring', readLocal: async () => { throw new Error('unexpected'); },
        });
        assert(value === 'fake-keyring');
    });
    await test('Un llavero roto o vacío permite consultar con la clave local', async () => {
        for (const lookup of [async () => null, async () => { throw new UsageError('keyring'); }]) {
            const value = await resolveDeepSeekToken(cancellable, {lookup, readLocal: async () => 'fake-local'});
            assert(value === 'fake-local');
        }
    });
    await test('Sin clave local se conserva el error del llavero y no se oculta la cancelación', async () => {
        file.delete(null);
        assert(await readDeepSeekClientToken(cancellable, {keyFile, environmentToken: null}) === null);
        for (const code of ['keyring', 'timeout']) {
            let actual = null;
            try {
                await resolveDeepSeekToken(cancellable, {
                    lookup: async () => { throw new UsageError(code); }, readLocal: async () => null,
                });
            } catch (error) {
                actual = error.code;
            }
            assert(actual === code);
        }
        const cancelled = new Gio.Cancellable();
        cancelled.cancel();
        let code = null;
        try {
            await readToken(cancelled, async () => { throw new Error('must not run'); });
        } catch (error) {
            code = error.code;
        }
        assert(code === 'timeout');
    });
    print(passed + ' pruebas de DeepSeek correctas.');
}
run().catch(error => { failure = error; }).finally(() => loop.quit());
loop.run();
if (file.query_exists(null))
    file.delete(null);
Gio.File.new_for_path(directory).delete(null);
if (failure)
    throw failure;
