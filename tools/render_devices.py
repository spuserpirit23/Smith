"""Device registry for hosts without a disk (Render free): kept on this PC, pasted into the
MITRA_DEVICES_JSON env var. Run with the backend's Python (it imports the backend package):

    backend\\.venv\\Scripts\\python tools\\render_devices.py add mitra-001
    backend\\.venv\\Scripts\\python tools\\render_devices.py add cam-001 --kind camera --paired-main mitra-001
    backend\\.venv\\Scripts\\python tools\\render_devices.py add phone-001
    backend\\.venv\\Scripts\\python tools\\render_devices.py json            # value for MITRA_DEVICES_JSON
    backend\\.venv\\Scripts\\python tools\\render_devices.py link phone-001 https://<app>.onrender.com
    backend\\.venv\\Scripts\\python tools\\render_devices.py flash mitra-001 https://<app>.onrender.com COM3 \\
        --wifi-ssid "My Hotspot" --wifi-pass "..."

Secrets live only in %LOCALAPPDATA%/mitra/render/secrets.json on this PC (never in the repo or on
Render); Render only gets the hashes.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from mitra.api.provisioning import make_device, nvs_csv  # noqa: E402
from mitra.repo import FileRepo  # noqa: E402

HOME = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "mitra" / "render"
REGISTRY = HOME / "devices.json"
SECRETS = HOME / "secrets.json"


def _secrets() -> dict[str, str]:
    return json.loads(SECRETS.read_text(encoding="utf-8")) if SECRETS.exists() else {}


def _repo() -> FileRepo:
    repo = FileRepo(str(REGISTRY))
    asyncio.run(repo.init())
    return repo


def cmd_add(a) -> None:
    HOME.mkdir(parents=True, exist_ok=True)
    repo = _repo()
    if asyncio.run(repo.get_device(a.id)) and not a.replace:
        sys.exit(f"{a.id} exists (use --replace to rotate its secret)")
    asyncio.run(repo.delete_device(a.id))
    dev, secret = make_device(a.id, a.kind, a.name or "", a.paired_main,
                              a.role if a.kind == "camera" else None, False)
    asyncio.run(repo.create_device(dev))
    s = _secrets()
    s[a.id] = secret
    SECRETS.write_text(json.dumps(s, indent=2), encoding="utf-8")
    print(f"added {a.id} ({a.kind}). Secret stored in {SECRETS}")
    print("Now update MITRA_DEVICES_JSON on Render with:  render_devices.py json")


def cmd_json(a) -> None:
    print(json.dumps(json.loads(REGISTRY.read_text(encoding="utf-8")), separators=(",", ":")))


def _device_and_secret(device_id: str):
    dev = asyncio.run(_repo().get_device(device_id))
    secret = _secrets().get(device_id)
    if not dev or not secret:
        sys.exit(f"unknown device {device_id!r} (add it first)")
    return dev, secret


def cmd_link(a) -> None:
    dev, secret = _device_and_secret(a.id)
    print(f"{a.url.rstrip('/')}/app/#id={dev.id}&key={secret}")


def cmd_flash(a) -> None:
    dev, secret = _device_and_secret(a.id)
    url = a.url.rstrip("/")
    csv = nvs_csv(dev, secret, url)          # wss://<host>/v1/device/ws and wss://<host>/mqtt
    if a.wifi_ssid:
        csv += f"wifi_ssid,data,string,{a.wifi_ssid}\nwifi_pass,data,string,{a.wifi_pass or ''}\n"
    with tempfile.TemporaryDirectory() as d:
        c, b = Path(d) / "creds.csv", Path(d) / "creds.bin"
        c.write_text(csv, encoding="utf-8", newline="\n")
        py = sys.executable
        subprocess.run([py, "-m", "esp_idf_nvs_partition_gen", "generate", str(c), str(b), "0x6000"], check=True,
                       stdout=subprocess.DEVNULL)
        if a.erase_wifi:   # forget the Wi-Fi saved on the board so the flashed one is used
            subprocess.run([py, "-m", "esptool", "--chip", "esp32", "-p", a.port, "erase-region", "0x9000", "0x6000"],
                           check=True)
        subprocess.run([py, "-m", "esptool", "--chip", "esp32", "-p", a.port, "write-flash", "0x12000", str(b)],
                       check=True)
    print(f"flashed {dev.id} -> {url}" + (f" on Wi-Fi {a.wifi_ssid!r}" if a.wifi_ssid else ""))


def main() -> None:
    ap = argparse.ArgumentParser(prog="render_devices.py")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("add")
    p.add_argument("id")
    p.add_argument("--kind", default="main", choices=["main", "camera"])
    p.add_argument("--name")
    p.add_argument("--paired-main")
    p.add_argument("--role", default="user", choices=["user", "room"])
    p.add_argument("--replace", action="store_true")
    p.set_defaults(fn=cmd_add)
    sub.add_parser("json").set_defaults(fn=cmd_json)
    p = sub.add_parser("link")
    p.add_argument("id")
    p.add_argument("url")
    p.set_defaults(fn=cmd_link)
    p = sub.add_parser("flash")
    p.add_argument("id")
    p.add_argument("url")
    p.add_argument("port")
    p.add_argument("--wifi-ssid")
    p.add_argument("--wifi-pass")
    p.add_argument("--erase-wifi", action="store_true")
    p.set_defaults(fn=cmd_flash)
    a = ap.parse_args()
    a.fn(a)


if __name__ == "__main__":
    main()
