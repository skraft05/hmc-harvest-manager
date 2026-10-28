#!/usr/bin/env python3
"""
Dual DICKEY-john GAC 2500i RS-232 CSV listener for Kraft HMC Harvest Manager.

Works on macOS and Windows.

Ports:
  Override with env HMC_GAC_A_PORT / HMC_GAC_B_PORT (e.g. COM3 / COM4 on Windows).
  macOS defaults: /dev/cu.usbserial-A9SSVWSC and /dev/cu.usbserial-A9SIXKQV
  Otherwise auto-picks the first two USB serial adapters.

Baud: 9600 8N1 CSV

Writes append-only ~/hmc-gac-bridge/readings.csv
Electron watches that file and shows readings in Harvest Day → Pending inbox.
Sample ID = scale ticket number (autofills moisture + test weight).
"""
from __future__ import annotations

import csv
import datetime as dt
import os
import pathlib
import platform
import re
import threading
import time
from typing import Optional

try:
    import serial
    from serial.tools import list_ports
except ImportError as e:
    raise SystemExit(
        "pyserial is required. Install with:\n"
        "  python3 -m pip install pyserial --user\n"
        "  (Windows: py -3 -m pip install pyserial --user)"
    ) from e

BAUD = 9600
OUT_DIR = pathlib.Path.home() / "hmc-gac-bridge"
OUT = OUT_DIR / "readings.csv"
FIELDS = [
    "received_at",
    "gac_unit",
    "date",
    "time",
    "product",
    "issue_id",
    "sample_id",
    "user_id",
    "customer_id",
    "moisture_pct",
    "test_weight_lbs_bu",
    "temperature_f",
    "raw",
]

MAC_DEFAULTS = {
    "GAC-A": "/dev/cu.usbserial-A9SSVWSC",
    "GAC-B": "/dev/cu.usbserial-A9SIXKQV",
}


def _port_sort_key(name: str):
    m = re.search(r"(\d+)$", name.replace("/dev/cu.usbserial-", "COM"))
    return (0, int(m.group(1))) if m else (1, name)


def _is_candidate(port) -> bool:
    blob = " ".join(
        str(x or "")
        for x in (port.device, port.description, port.manufacturer, port.hwid)
    ).lower()
    if "bluetooth" in blob:
        return False
    if platform.system() == "Darwin":
        return "usbserial" in blob or "usbmodem" in blob or "/dev/cu." in port.device
    # Windows / Linux USB-serial adapters
    return bool(
        re.search(r"com\d+", port.device, re.I)
        or "usb" in blob
        or "ftdi" in blob
        or "ch340" in blob
        or "cp210" in blob
        or "prolific" in blob
        or "serial" in blob
    )


def resolve_ports() -> dict[str, str]:
    env_a = os.environ.get("HMC_GAC_A_PORT", "").strip()
    env_b = os.environ.get("HMC_GAC_B_PORT", "").strip()
    if env_a or env_b:
        ports = {}
        if env_a:
            ports["GAC-A"] = env_a
        if env_b:
            ports["GAC-B"] = env_b
        if len(ports) == 1:
            # Single override — still try to discover the other
            other = discover_serial_devices()
            for d in other:
                if d not in ports.values():
                    label = "GAC-B" if "GAC-A" in ports else "GAC-A"
                    ports[label] = d
                    break
        return ports

    if platform.system() == "Darwin":
        # Prefer Kraft's known adapters when present
        known = {
            k: v for k, v in MAC_DEFAULTS.items() if pathlib.Path(v).exists()
        }
        if len(known) >= 2:
            return known
        found = discover_serial_devices()
        # Keep known first, then fill from scan
        ordered = list(dict.fromkeys([*known.values(), *found]))
        out = {}
        for i, label in enumerate(("GAC-A", "GAC-B")):
            if i < len(ordered):
                out[label] = ordered[i]
            elif label in MAC_DEFAULTS:
                out[label] = MAC_DEFAULTS[label]
        return out or dict(MAC_DEFAULTS)

    found = discover_serial_devices()
    if not found:
        # Still open named COMs so reconnect loop keeps trying
        return {"GAC-A": "COM3", "GAC-B": "COM4"}
    out = {"GAC-A": found[0]}
    if len(found) > 1:
        out["GAC-B"] = found[1]
    else:
        out["GAC-B"] = found[0]
    return out


def discover_serial_devices() -> list[str]:
    devices = [p.device for p in list_ports.comports() if _is_candidate(p)]
    return sorted(set(devices), key=_port_sort_key)


def ensure_out() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    if not OUT.exists():
        OUT.write_text(",".join(FIELDS) + "\n", encoding="utf-8")


def _numeric(s: str) -> str:
    return re.sub(r"[^0-9.]", "", s or "")


def parse_gac_fields(parts: list[str]) -> Optional[dict]:
    """
    Normal GAC CSV:
      date,time,product,issue_id,sample_id,user_id,customer_id,moisture,tw,temp

    Some units insert an empty sample_id slot (extra comma), e.g.:
      ...,20200415N,,123453,!UGMAUSER,Test,13.5,50.9,70.2
    which would otherwise shift moisture into the customer column and be dropped
    by the app (empty sample_id / non-numeric moisture).
    """
    if len(parts) < 10:
        return None

    # Empty sample_id field with a following value → treat as shifted row.
    if parts[4] == "" and len(parts) >= 11:
        sample_id, user_id, customer_id = parts[5], parts[6], parts[7]
        moisture, tw, temp = parts[8], parts[9], parts[10]
    else:
        sample_id, user_id, customer_id = parts[4], parts[5], parts[6]
        moisture, tw, temp = parts[7], parts[8], parts[9]

    moisture_n, tw_n, temp_n = _numeric(moisture), _numeric(tw), _numeric(temp)
    # If still misaligned (customer looks numeric / moisture doesn't), recover
    # using the last three numeric tokens among the trailing fields.
    if not sample_id or not moisture_n or not tw_n:
        nums = []
        for i, p in enumerate(parts):
            n = _numeric(p)
            if n and re.search(r"\d", n):
                nums.append((i, n))
        if len(nums) >= 3:
            # last three numerics ≈ moisture, tw, temp (temp may be last)
            (_i_m, moisture_n), (_i_tw, tw_n), (_i_t, temp_n) = nums[-3:]
            # sample_id: first largely-numeric field after issue_id (index 3)
            if not sample_id:
                for i, p in enumerate(parts[4:], start=4):
                    if i >= nums[-3][0]:
                        break
                    if p and re.fullmatch(r"\d{3,}", p.strip()):
                        sample_id = p.strip()
                        break

    if not sample_id or not moisture_n or not tw_n:
        return None

    return {
        "date": parts[0],
        "time": parts[1],
        "product": parts[2],
        "issue_id": parts[3],
        "sample_id": sample_id,
        "user_id": user_id,
        "customer_id": customer_id,
        "moisture_pct": moisture_n,
        "test_weight_lbs_bu": tw_n,
        "temperature_f": temp_n,
    }


def parse_line(unit: str, line: str) -> None:
    line = line.strip()
    if not line or line.startswith("---") or line.startswith("Total"):
        return
    parts = [p.strip() for p in line.split(",")]
    parsed = parse_gac_fields(parts)
    if not parsed:
        print(f"[{unit}] unparsed: {line}")
        return
    row = {
        "received_at": dt.datetime.now().isoformat(timespec="seconds"),
        "gac_unit": unit,
        "raw": line,
        **parsed,
    }
    with OUT.open("a", newline="", encoding="utf-8") as f:
        csv.DictWriter(f, fieldnames=FIELDS).writerow(row)
    print(
        f"[{unit}] Sample {row['sample_id']}  {row['moisture_pct']}%  "
        f"{row['test_weight_lbs_bu']} lb/bu  ({row['customer_id']})"
    )


def listen(unit: str, port: str) -> None:
    while True:
        try:
            with serial.Serial(port, BAUD, timeout=1) as ser:
                print(f"[{unit}] listening on {port}")
                buf = ""
                while True:
                    chunk = ser.read(ser.in_waiting or 1).decode("utf-8", "replace")
                    if not chunk:
                        continue
                    buf += chunk
                    while "\n" in buf:
                        line, buf = buf.split("\n", 1)
                        parse_line(unit, line.replace("\r", ""))
        except Exception as e:
            print(f"[{unit}] reconnecting ({e})")
            time.sleep(2)


def main() -> None:
    ensure_out()
    ports = resolve_ports()
    print(f"Platform: {platform.system()}  ports: {ports}")
    for unit, port in ports.items():
        threading.Thread(target=listen, args=(unit, port), daemon=True).start()
    print(f"Writing to {OUT}")
    print("Run a sample or Test Print on either GAC. Ctrl+C to stop.")
    threading.Event().wait()


if __name__ == "__main__":
    main()
