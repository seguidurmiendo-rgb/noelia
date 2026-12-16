#!/usr/bin/env python3
"""Instalador de la automatización 24h de catálogos Vittoria en la máquina destino."""

import argparse
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

DEFAULT_API_URL = (
    "https://script.google.com/macros/s/"
    "AKfycbznkWrgiymjidOLTSMAcb67D9WWhJ28nStM_R_3gzWYbZxCe0G2YUPyFovIlt_HgjRf/exec"
)
DEFAULT_CRON = "CRON_TZ=America/Argentina/Buenos_Aires */5 * * * *"
SIDECAR_ID = "vittoria-cola-catalogos"
DISPLAY_NAME = "Procesador de Catálogos Vittoria (24h)"


def ensure_python_deps() -> None:
    missing = [pkg for mod, pkg in (("fitz", "pymupdf"), ("PIL", "pillow")) if importlib.util.find_spec(mod) is None]
    if not missing:
        return
    print(f"Instalando dependencias Python faltantes: {', '.join(missing)}...")
    subprocess.run([sys.executable, "-m", "pip", "install", *missing], check=True)


def build_agent_prompt(
    repo_dir: Path,
    skill_md: Path,
    cola_client: Path,
    catalog_tool: Path,
    sync_script: Path,
    work_scratch: Path,
    python_exe: Path,
) -> str:
    return (
        f"Lee primero la skill `{skill_md}` y seguí estrictamente sus reglas (prohibido tocar `O:\\`). "
        f"Usá `{work_scratch}` como carpeta temporal para descargas, PDFs optimizados y previews. "
        f"1) Ejecutá `\"{python_exe}\" \"{cola_client}\" list-pending` para obtener los envíos en estado PENDIENTE. "
        f"Si `count` es 0, terminá de inmediato sin hacer cambios. "
        f"2) Por cada envío PENDIENTE (en orden cronológico): "
        f"a) Marcá estado PROCESANDO con `\"{python_exe}\" \"{cola_client}\" set-status --id <ID> --status PROCESANDO --result \"Procesando en máquina 24h...\"`. "
        f"b) Si `Tipo` es `PDF` y trae `File_ID`: descargalo con `gdrive readonly download <File_ID> --out \"{work_scratch}\\orig_<ID>.pdf\"`, "
        f"inspeccionalo con `\"{python_exe}\" \"{catalog_tool}\" inspect-pdf --input \"{work_scratch}\\orig_<ID>.pdf\" --output \"{work_scratch}\\inspect_<ID>.json\" --preview-dir \"{work_scratch}\\previews_<ID>\"` para confirmar marca (si `Marca` era `AUTO`), "
        f"optimizalo debajo de 23.0 MB con `\"{python_exe}\" \"{catalog_tool}\" optimize-pdf`, verificá las vistas previas con `read_file`, "
        f"subilo a la subcarpeta correspondiente dentro de `Catalogos` (`1eiXyk3hAqvhl1xY3TtZBa5IPfU5V7EAZ`), verificá el tamaño exacto, "
        f"enviá a la papelera los PDFs anteriores de esa misma marca y también el archivo temporal `<File_ID>` de la bandeja. "
        f"c) Si `Tipo` es `LINK`: delegá primero en el subagente `browser` (`Model: \"flash\"`) para inspeccionar `Origen`; si hay CAPTCHA/bloqueo, "
        f"marcá ERROR con `set-status` y seguí con el siguiente; si hay PDF nativo o visor compatible (FlipHTML5, Peiperless, TurnJS), "
        f"compilalo/optimizalo debajo de 23.0 MB en `{work_scratch}` con `{catalog_tool}`, verificá las previews, subilo a la carpeta de la marca en `Catalogos`, verificá peso y enviá anteriores a la papelera. "
        f"d) Marcá COMPLETADO con `\"{python_exe}\" \"{cola_client}\" set-status --id <ID> --status COMPLETADO --result \"Publicado (<MB> MB) <URL_FINAL_DRIVE>\"` "
        f"(o ERROR explicando el motivo si falló). "
        f"3) Tras procesar los envíos exitosos, ejecutá en `{repo_dir}`: `node \"{sync_script}\"` para actualizar `catalogs.json`. "
        f"Si `catalogs.json` cambió, ejecutá `git pull --rebase origin main`, `git add catalogs.json`, "
        f"`git commit -m \"Auto-sync catálogo desde cola 24h\"` y `git push origin main` para que la web pública muestre el cambio en 1 minuto."
    )


def run_smoke_test(installed_gate: Path) -> None:
    if os.name == "nt":
        cmd = [sys.executable, str(installed_gate), "--force-open", "cmd", "/c", "echo", "WRAPPER_OK"]
    else:
        cmd = [sys.executable, str(installed_gate), "--force-open", "echo", "WRAPPER_OK"]

    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0 or "WRAPPER_OK" not in proc.stdout:
        raise RuntimeError(
            f"Smoke test del gate falló (code={proc.returncode}, stdout={proc.stdout!r}, stderr={proc.stderr!r})"
        )


def main() -> int:
    default_repo = Path(__file__).resolve().parents[4]
    parser = argparse.ArgumentParser(
        description="Instala y configura la automatización 24h de catálogos Vittoria en esta máquina."
    )
    parser.add_argument("--worker-token", required=True, help="WORKER_TOKEN generado en Apps Script (vittoria-admin)")
    parser.add_argument("--api-url", default=DEFAULT_API_URL, help="URL de ejecución Web App de vittoria-admin")
    parser.add_argument("--repo-dir", default=str(default_repo), help="Ruta local al repositorio Noelia")
    parser.add_argument("--cron", default=DEFAULT_CRON, help="Expresión CRON_TZ para el scheduler")
    parser.add_argument("--skip-api-test", action="store_true", help="Omite la prueba de conexión inicial a Apps Script")
    args = parser.parse_args()

    repo_dir = Path(args.repo_dir).resolve()
    scripts_dir = repo_dir / ".agents" / "skills" / "vittoria-catalogos-drive" / "scripts"
    skill_md = repo_dir / ".agents" / "skills" / "vittoria-catalogos-drive" / "SKILL.md"
    cola_client = scripts_dir / "cola_client.py"
    catalog_tool = scripts_dir / "catalog_tool.py"
    gate_source = scripts_dir / "check_and_trigger_cola.py"
    sync_script = repo_dir / "sync_catalogs.js"

    for required in (skill_md, cola_client, catalog_tool, gate_source, sync_script):
        if not required.exists():
            print(f"ERROR: no se encontró el archivo requerido: {required}", file=sys.stderr)
            return 1

    ensure_python_deps()

    sidecar_dir = Path.home() / ".gemini" / "config" / "sidecars" / SIDECAR_ID
    sidecar_dir.mkdir(parents=True, exist_ok=True)
    work_scratch = (Path(tempfile.gettempdir()) / "vittoria_worker").resolve()
    work_scratch.mkdir(parents=True, exist_ok=True)

    worker_cfg_path = sidecar_dir / "worker_config.json"
    with open(worker_cfg_path, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(
            {
                "api_url": args.api_url.strip(),
                "worker_token": args.worker_token.strip(),
            },
            fh,
            indent=2,
        )
        fh.write("\n")

    installed_gate = sidecar_dir / "check_and_trigger_cola.py"
    gate_text = gate_source.read_text(encoding="utf-8").replace("\r\n", "\n")
    installed_gate.write_text(gate_text, encoding="utf-8", newline="\n")

    if not args.skip_api_test:
        test_proc = subprocess.run(
            [sys.executable, str(cola_client), "--config", str(worker_cfg_path), "test"],
            capture_output=True,
            text=True,
            check=False,
        )
        if test_proc.returncode != 0:
            print("ERROR validando WORKER_TOKEN contra Apps Script:", file=sys.stderr)
            print(test_proc.stderr or test_proc.stdout, file=sys.stderr)
            return 1
        print(test_proc.stdout.strip())

    python_exe = Path(sys.executable).resolve()
    prompt = build_agent_prompt(repo_dir, skill_md, cola_client, catalog_tool, sync_script, work_scratch, python_exe)

    sidecar_payload = {
        "builtin": "schedule",
        "args": [
            args.cron,
            str(python_exe),
            str(installed_gate),
            "agentapi",
            "new-conversation",
            "--",
            prompt,
        ],
        "restart_policy": "always",
        "display_name": DISPLAY_NAME,
        "description": (
            "Cada 5 minutos (America/Argentina/Buenos_Aires) verifica sin gastar tokens si hay catálogos "
            "pendientes en COLA_CATALOGOS y lanza Antigravity solo cuando hay envíos nuevos."
        ),
        "agent_permissions": {
            "workspace_uris": [repo_dir.as_uri()],
            "access_grants": [
                f"read_file({repo_dir})",
                f"write_file({repo_dir})",
                f"read_file({work_scratch})",
                f"write_file({work_scratch})",
                f"command({python_exe})",
                "command(python)",
                "command(node)",
                "command(gdrive readonly)",
                "command(gdrive mutate)",
                "command(git pull)",
                "command(git status)",
                "command(git add)",
                "command(git commit)",
                "command(git push)",
                "read_url(script.google.com)",
                "read_url(script.googleusercontent.com)",
                "read_url(drive.google.com)",
            ],
        },
    }

    sidecar_json_path = sidecar_dir / "sidecar.json"
    with open(sidecar_json_path, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(sidecar_payload, fh, indent=2, ensure_ascii=False)
        fh.write("\n")

    run_smoke_test(installed_gate)

    print("SETUP_WORKER_24H_OK")
    print(f"SIDECAR_DIR={sidecar_dir}")
    print(f"SIDECAR_JSON={sidecar_json_path}")
    print(f"WORKER_CONFIG={worker_cfg_path}")
    print(f"DISPLAY_NAME={DISPLAY_NAME}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
