"""Verify the actual native messaging protocol and GSettings persistence in isolation."""
import json
import os
import shutil
import struct
import subprocess
import tempfile
from pathlib import Path

root = Path(__file__).resolve().parent.parent
schema = "org.gnome.shell.extensions.consumo-ia"
billing = "ABC123-DEF456-012ABC"

with tempfile.TemporaryDirectory(prefix="consumo-ia-native-test-") as directory:
    path = Path(directory)
    local_extension = path / "extension"
    shutil.copytree(root / "extension", local_extension, ignore=shutil.ignore_patterns("gschemas.compiled"))
    schemas = local_extension / "schemas"
    subprocess.run(["glib-compile-schemas", "--strict", str(schemas)], check=True)
    env = {**os.environ, "GSETTINGS_BACKEND": "keyfile", "XDG_CONFIG_HOME": str(path / "config")}
    gsettings = ["gsettings", "--schemadir", str(schemas)]

    def set_setting(key, value):
        subprocess.run([*gsettings, "set", schema, key, value], env=env, check=True)

    def get_setting(key):
        return subprocess.check_output([*gsettings, "get", schema, key], env=env, text=True)

    def request(message):
        payload = json.dumps(message).encode()
        response = subprocess.check_output(
            [str(local_extension / "studio-native-host.js")],
            input=struct.pack("<I", len(payload)) + payload,
            env=env,
        )
        assert struct.unpack("<I", response[:4])[0] == len(response[4:])
        return json.loads(response[4:])

    assert request({"op": "config"}) == {"connection": None}
    set_setting("studio-config", str({"project": "example-project", "billing": billing}))
    set_setting("show-studio", "true")
    assert request({"op": "config"}) == {"connection": None}
    mode = {"mode": "existing-page"}
    connection = request({"op": "config", **mode})["connection"]
    assert connection["billing"] == billing
    assert request({"op": "result", **mode, **connection, "amount": "37.33", "currency": "EUR"}) == {"ok": True}
    saved = get_setting("studio-prepay")
    assert "'amount': '37.33'" in saved and "'source': 'browser'" in saved
    assert request({"op": "result", **mode, **connection, "error": "studioBrowserPage"}) == {"ok": True}
    assert get_setting("studio-prepay") == saved
    assert "studioBrowserPage" in get_setting("studio-prepay-status")
    assert request({"op": "result", **mode, **connection, "amount": "not an amount", "currency": "EUR"}) == {"ok": False}
    assert get_setting("studio-prepay") == saved
    balances = [{"currency": "EUR", "monthlyCost": 4.29, "cost": 8.55, "credits": -1.69, "net": 6.86}]
    assert request({"op": "spend", **mode, **connection, "balances": balances}) == {"ok": True}
    spend = get_setting("studio-last-reading")
    assert '"automatic":true' in spend and '"monthlyCost":4.29' in spend
    assert request({"op": "spend", **mode, **connection, "error": "studioSpendLoading"}) == {"ok": True}
    assert get_setting("studio-last-reading") == spend
    assert "studioSpendLoading" in get_setting("studio-spend-status")

print("✓ Mensajería nativa real: protocolo, persistencia aislada y conservación del saldo ante fallos.")
