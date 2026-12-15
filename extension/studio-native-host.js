#!/usr/bin/gjs -m
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import {studioBridgeRequest} from './studio-bridge.js';

function readExact(input, size) {
    const buffer = new Uint8Array(size);
    let offset = 0;
    while (offset < size) {
        const bytes = input.read_bytes(size - offset, null).get_data();
        if (!bytes.length)
            throw new Error('Incomplete native message');
        buffer.set(bytes, offset);
        offset += bytes.length;
    }
    return buffer;
}

function readMessage(input) {
    const header = readExact(input, 4);
    const size = new DataView(header.buffer).getUint32(0, true);
    if (size === 0 || size > 65536)
        throw new Error('Invalid native message size');
    return JSON.parse(new TextDecoder().decode(readExact(input, size)));
}

function writeMessage(output, message) {
    const payload = new TextEncoder().encode(JSON.stringify(message));
    const header = new Uint8Array(4);
    new DataView(header.buffer).setUint32(0, payload.length, true);
    output.write_all(header, null);
    output.write_all(payload, null);
    output.flush(null);
}

function settings() {
    const schemaDir = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('schemas').get_path();
    const source = Gio.SettingsSchemaSource.new_from_directory(schemaDir, Gio.SettingsSchemaSource.get_default(), false);
    return new Gio.Settings({settings_schema: source.lookup('org.gnome.shell.extensions.consumo-ia', false)});
}

const input = new GioUnix.InputStream({fd: 0, close_fd: false});
const output = new GioUnix.OutputStream({fd: 1, close_fd: false});
try {
    const result = studioBridgeRequest(settings(), readMessage(input));
    Gio.Settings.sync();
    writeMessage(output, result);
} catch {
    writeMessage(output, {ok: false, error: 'nativeHost'});
}
