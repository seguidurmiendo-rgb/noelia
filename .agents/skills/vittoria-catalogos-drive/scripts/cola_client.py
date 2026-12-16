#!/usr/bin/env python3
"""Cliente CLI para consultar y actualizar la cola COLA_CATALOGOS en vittoria-admin."""

import argparse
import json
import os
import sys
import time
from urllib import error as urllib_error
from urllib import request as urllib_request

DEFAULT_CONFIG_PATH = os.path.join(
    os.path.expanduser("~"),
    ".gemini",
    "config",
    "sidecars",
    "vittoria-cola-catalogos",
    "worker_config.json",
)
REQUEST_TIMEOUT_S = 25
MAX_RETRIES = 3


def resolve_config_path(explicit_path: str | None) -> str:
    """Devuelve la ruta efectiva hacia worker_config.json."""
    if explicit_path:
        return os.path.abspath(os.path.expanduser(explicit_path))
    env_path = os.environ.get("VITTORIA_WORKER_CONFIG", "").strip()
    if env_path:
        return os.path.abspath(os.path.expanduser(env_path))
    return DEFAULT_CONFIG_PATH


def load_config(config_path: str) -> tuple[str, str]:
    """Carga api_url y worker_token desde worker_config.json."""
    if not os.path.exists(config_path):
        raise RuntimeError(
            f"No existe el archivo de configuración {config_path}. "
            "Ejecutá setup_worker_24h.py --worker-token <TOKEN> primero."
        )
    with open(config_path, "r", encoding="utf-8") as fh:
        data = json.load(fh)
    api_url = str(data.get("api_url", "")).strip()
    worker_token = str(data.get("worker_token", "")).strip()
    if not api_url or not worker_token:
        raise RuntimeError(
            f"Configuración incompleta en {config_path}: faltan api_url o worker_token."
        )
    return api_url, worker_token


def post_action(api_url: str, worker_token: str, action: str, payload: dict | None = None):
    """Envía una petición POST JSON a Apps Script con reintentos ante errores transitorios."""
    body_obj: dict = {"action": action, "workerToken": worker_token}
    if payload is not None:
        body_obj["payload"] = payload

    raw_bytes = json.dumps(body_obj).encode("utf-8")
    last_err: Exception | None = None

    for attempt in range(MAX_RETRIES):
        req = urllib_request.Request(
            api_url,
            data=raw_bytes,
            method="POST",
            headers={
                "Content-Type": "text/plain; charset=utf-8",
                "Accept": "application/json",
            },
        )
        try:
            with urllib_request.urlopen(req, timeout=REQUEST_TIMEOUT_S) as resp:
                text = resp.read().decode("utf-8", errors="replace").strip()
                return json.loads(text)
        except urllib_error.HTTPError as exc:
            body_err = ""
            try:
                body_err = exc.read(300).decode("utf-8", errors="replace").strip()
            except Exception:
                pass
            if exc.code in (429, 500, 502, 503, 504) and attempt < MAX_RETRIES - 1:
                last_err = exc
                time.sleep(2 ** attempt)
                continue
            raise RuntimeError(f"HTTP {exc.code} desde Apps Script: {body_err or exc.reason}") from exc
        except (urllib_error.URLError, TimeoutError, OSError, json.JSONDecodeError) as exc:
            last_err = exc
            if attempt < MAX_RETRIES - 1:
                time.sleep(2 ** attempt)
                continue
            raise RuntimeError(f"Error consultando Apps Script ({action}): {exc}") from exc

    raise RuntimeError(f"Falló la petición {action}: {last_err}")


def fetch_pending_items(api_url: str, worker_token: str) -> list[dict]:
    """Obtiene los ítems en estado PENDIENTE validando respuesta y autorización."""
    data = post_action(api_url, worker_token, "getPendientesCatalogos")
    if isinstance(data, dict):
        if data.get("unauthorized") or data.get("error") == "UNAUTHORIZED":
            raise RuntimeError("UNAUTHORIZED: WORKER_TOKEN inválido o no configurado en ScriptProperties.")
        if data.get("error"):
            raise RuntimeError(f"Error de Apps Script: {data['error']}")
        if isinstance(data.get("items"), list):
            return data["items"]
        raise RuntimeError(f"Respuesta inesperada de getPendientesCatalogos: {data}")
    if isinstance(data, list):
        return data
    raise RuntimeError(f"Formato inválido recibido de getPendientesCatalogos: {type(data).__name__}")


def cmd_test(api_url: str, worker_token: str) -> int:
    items = fetch_pending_items(api_url, worker_token)
    print(f"COLA_OK pending={len(items)}")
    return 0


def cmd_list_pending(api_url: str, worker_token: str) -> int:
    items = fetch_pending_items(api_url, worker_token)
    print(json.dumps({"count": len(items), "items": items}, indent=2, ensure_ascii=False))
    return 0


def cmd_set_status(api_url: str, worker_token: str, item_id: str, status: str, result: str) -> int:
    norm_status = status.strip().upper()
    resp = post_action(
        api_url,
        worker_token,
        "updateEstadoCatalogo",
        {"id": item_id.strip(), "estado": norm_status, "resultado": result},
    )
    if not isinstance(resp, dict):
        raise RuntimeError(f"Respuesta inesperada al actualizar estado: {resp}")
    if resp.get("unauthorized") or resp.get("error") == "UNAUTHORIZED":
        raise RuntimeError("UNAUTHORIZED: WORKER_TOKEN inválido al actualizar estado.")
    if resp.get("error"):
        raise RuntimeError(f"Error actualizando estado en Apps Script: {resp['error']}")
    if not resp.get("success"):
        raise RuntimeError(f"Apps Script no confirmó éxito: {resp}")
    print(f"STATUS_UPDATED id={item_id.strip()} status={norm_status}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Cliente CLI de cola de catálogos Vittoria")
    parser.add_argument(
        "--config",
        default=None,
        help="Ruta alternativa a worker_config.json (opcional)",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("test", help="Prueba conexión y autenticación WORKER_TOKEN contra Apps Script")
    sub.add_parser("list-pending", help="Lista en JSON los ítems PENDIENTE en COLA_CATALOGOS")

    p_status = sub.add_parser("set-status", help="Actualiza el estado y resultado de un envío")
    p_status.add_argument("--id", required=True, help="ID del envío (ej: CAT-20261216-...)")
    p_status.add_argument(
        "--status",
        required=True,
        choices=["PROCESANDO", "COMPLETADO", "ERROR", "CANCELADO", "PENDIENTE"],
        help="Nuevo estado del envío",
    )
    p_status.add_argument("--result", default="", help="Texto de resultado o URL final en Drive")
    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    try:
        config_path = resolve_config_path(args.config)
        api_url, worker_token = load_config(config_path)
        if args.command == "test":
            return cmd_test(api_url, worker_token)
        if args.command == "list-pending":
            return cmd_list_pending(api_url, worker_token)
        if args.command == "set-status":
            return cmd_set_status(api_url, worker_token, args.id, args.status, args.result)
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    return 1


if __name__ == "__main__":
    sys.exit(main())
