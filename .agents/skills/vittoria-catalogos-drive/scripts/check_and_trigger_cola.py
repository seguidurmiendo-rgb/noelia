#!/usr/bin/env python3
"""Gate script de 0 tokens: consulta COLA_CATALOGOS y solo ejecuta agentapi si hay envíos pendientes."""

import json
import os
import shutil
import subprocess
import sys
import time
from urllib import request as urllib_request

COOLDOWN_SECONDS = 900  # 15 minutos entre reintentos del mismo ID
HTTP_TIMEOUT_S = 20

DEFAULT_CONFIG_PATH = os.path.join(
    os.path.expanduser("~"),
    ".gemini",
    "config",
    "sidecars",
    "vittoria-cola-catalogos",
    "worker_config.json",
)


def find_sidecar_dir() -> str:
    local_cfg = os.path.join(os.path.dirname(os.path.abspath(__file__)), "worker_config.json")
    if os.path.exists(local_cfg):
        return os.path.dirname(local_cfg)
    return os.path.dirname(DEFAULT_CONFIG_PATH)


def load_config(explicit_cfg: str | None) -> tuple[str, str, str]:
    if explicit_cfg:
        cfg_path = os.path.abspath(os.path.expanduser(explicit_cfg))
    else:
        sidecar_cfg = os.path.join(find_sidecar_dir(), "worker_config.json")
        cfg_path = sidecar_cfg if os.path.exists(sidecar_cfg) else DEFAULT_CONFIG_PATH

    if not os.path.exists(cfg_path):
        raise RuntimeError(f"No se encontró worker_config.json en {cfg_path}")

    with open(cfg_path, "r", encoding="utf-8") as fh:
        data = json.load(fh)

    api_url = str(data.get("api_url", "")).strip()
    worker_token = str(data.get("worker_token", "")).strip()
    if not api_url or not worker_token:
        raise RuntimeError("worker_config.json incompleto: faltan api_url o worker_token")

    return api_url, worker_token, os.path.dirname(cfg_path)


def fetch_pending(api_url: str, worker_token: str) -> list[dict]:
    body = json.dumps({"action": "getPendientesCatalogos", "workerToken": worker_token}).encode("utf-8")
    req = urllib_request.Request(
        api_url,
        data=body,
        method="POST",
        headers={
            "Content-Type": "text/plain; charset=utf-8",
            "Accept": "application/json",
        },
    )
    with urllib_request.urlopen(req, timeout=HTTP_TIMEOUT_S) as resp:
        raw = resp.read().decode("utf-8", errors="replace").strip()
    parsed = json.loads(raw)
    if isinstance(parsed, dict):
        if parsed.get("unauthorized") or parsed.get("error") == "UNAUTHORIZED":
            raise RuntimeError("UNAUTHORIZED: WORKER_TOKEN rechazado por Apps Script")
        if parsed.get("error"):
            raise RuntimeError(f"Error de Apps Script: {parsed['error']}")
        if isinstance(parsed.get("items"), list):
            return parsed["items"]
        return []
    return parsed if isinstance(parsed, list) else []


def load_recent_triggers(trigger_file: str, now_ts: float) -> dict[str, float]:
    if not os.path.exists(trigger_file):
        return {}
    try:
        with open(trigger_file, "r", encoding="utf-8") as fh:
            raw = json.load(fh)
        if not isinstance(raw, dict):
            return {}
        return {
            str(k): float(v)
            for k, v in raw.items()
            if isinstance(v, (int, float)) and (now_ts - float(v)) < COOLDOWN_SECONDS
        }
    except Exception:
        return {}


def save_recent_triggers(trigger_file: str, data: dict[str, float]) -> None:
    tmp_path = trigger_file + ".tmp"
    with open(tmp_path, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2)
    os.replace(tmp_path, trigger_file)


def run_forwarded_command(forward_cmd: list[str]) -> int:
    if not forward_cmd:
        print("ERROR: falta comando a ejecutar después del gate.", file=sys.stderr)
        return 1
    exe = shutil.which(forward_cmd[0]) or forward_cmd[0]
    proc = subprocess.run([exe, *forward_cmd[1:]], check=False)
    return proc.returncode


def parse_cli_args(argv: list[str]) -> tuple[bool, bool, str | None, list[str]]:
    force_open = False
    dry_run = False
    config_path = None
    idx = 0

    while idx < len(argv):
        arg = argv[idx]
        if arg == "--force-open":
            force_open = True
            idx += 1
        elif arg == "--dry-run":
            dry_run = True
            idx += 1
        elif arg == "--config" and idx + 1 < len(argv):
            config_path = argv[idx + 1]
            idx += 2
        else:
            break

    return force_open, dry_run, config_path, argv[idx:]


def main() -> int:
    force_open, dry_run, config_path, forward_cmd = parse_cli_args(sys.argv[1:])

    if force_open:
        return run_forwarded_command(forward_cmd)

    try:
        api_url, worker_token, sidecar_dir = load_config(config_path)
        pending = fetch_pending(api_url, worker_token)
    except Exception as exc:
        print(f"ERROR gate cola: {exc}", file=sys.stderr)
        return 1

    now_ts = time.time()
    trigger_file = os.path.join(sidecar_dir, "last_trigger.json")
    recent = load_recent_triggers(trigger_file, now_ts)

    fresh_items = []
    for item in pending:
        item_id = str(item.get("ID") or "").strip()
        if not item_id or item_id not in recent:
            fresh_items.append(item)

    if dry_run:
        if fresh_items:
            print(f"GATE_OPEN count={len(fresh_items)}")
        else:
            print("GATE_CLOSED count=0")
        return 0

    if not fresh_items:
        # Sin novedades: salir silenciosamente con 0 consumo de IA
        return 0

    for item in fresh_items:
        item_id = str(item.get("ID") or "").strip()
        if item_id:
            recent[item_id] = now_ts
    save_recent_triggers(trigger_file, recent)

    return run_forwarded_command(forward_cmd)


if __name__ == "__main__":
    sys.exit(main())
