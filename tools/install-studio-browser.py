#!/usr/bin/env python3
"""Install the local browser companion without changing Chrome profiles."""
import base64
import hashlib
import json
import os
import shutil
import sys
from pathlib import Path

project = Path(sys.argv[1])
extension = Path(sys.argv[2])
home = Path.home()
data_home = Path(os.environ.get("XDG_DATA_HOME") or home / ".local/share")
config_home = Path(os.environ.get("XDG_CONFIG_HOME") or home / ".config")
browser_dir = data_home / "consumo-ia/studio-browser"
browser_dir.mkdir(parents=True, exist_ok=True)
for filename in ("manifest.json", "background.mjs", "billing.mjs", "spend.mjs", "sync.mjs"):
    shutil.copyfile(project / "browser" / filename, browser_dir / filename)

key = json.loads((browser_dir / "manifest.json").read_text())["key"]
digest = hashlib.sha256(base64.b64decode(key)).hexdigest()[:32]
extension_id = digest.translate(str.maketrans("0123456789abcdef", "abcdefghijklmnop"))
host = {
    "name": "com.consumo_ia.studio",
    "description": "Consumo IA – Google AI Studio prepaid balance",
    "path": str(extension / "studio-native-host.js"),
    "type": "stdio",
    "allowed_origins": [f"chrome-extension://{extension_id}/"],
}
for browser in ("google-chrome", "chromium"):
    target = config_home / browser / "NativeMessagingHosts" / "com.consumo_ia.studio.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(host, indent=2) + "\n")
print(f"Complemento de Chrome preparado: {browser_dir}")
