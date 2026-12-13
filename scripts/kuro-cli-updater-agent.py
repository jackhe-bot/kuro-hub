#!/usr/bin/env python3
"""
Kuro Hub Host CLI Updater Daemon (`kuro-cli-updater`).

Strictly allowlisted, Bearer-token-authenticated HTTP daemon for checking,
upgrading, smoke-testing, and rolling back host AI CLI executors
(`opencode` and `agy`). Zero third-party dependencies (Python 3.10+ stdlib).

Endpoints:
  GET  /healthz   (public)
  GET  /status    (Bearer auth)
  POST /check     (Bearer auth)
  POST /upgrade   (Bearer auth)
  POST /rollback  (Bearer auth)
"""

from __future__ import annotations

import datetime
import hmac
import http.server
import json
import logging
import os
import pathlib
import re
import shutil
import signal
import subprocess
import sys
import threading
import urllib.error
import urllib.request
from typing import Any

SERVICE_NAME = "kuro-cli-updater"
DEFAULT_BIND = os.environ.get("KURO_CLI_UPDATER_BIND", "127.0.0.1")
DEFAULT_PORT = 4431
DEFAULT_TOKEN_FILE = "/etc/kuro-cli-updater/token"
DEFAULT_STATE_FILE = "/var/lib/kuro-cli-updater/state.json"
DEFAULT_PROXY = "http://127.0.0.1:7890"

OPENCODE_BIN = pathlib.Path(
    os.environ.get("OPENCODE_BIN", "/opt/dsh-executors/bin/opencode")
)
OPENCODE_NODE_BIN_DIR = pathlib.Path(
    os.environ.get("OPENCODE_NODE_BIN_DIR", "/root/.nvm/versions/node/v22.22.0/bin")
)
OPENCODE_NODE_MODULES_DIR = pathlib.Path(
    os.environ.get(
        "OPENCODE_NODE_MODULES_DIR",
        "/root/.nvm/versions/node/v22.22.0/lib/node_modules/opencode-ai",
    )
)
OPENCODE_REFRESH_MODELS_BIN = pathlib.Path(
    os.environ.get("OPENCODE_REFRESH_MODELS_BIN", "/opt/dsh-executors/refresh-models")
)
OPENCODE_SMOKE_USER = os.environ.get("OPENCODE_SMOKE_USER", "dsh-oc")

AGY_BIN = pathlib.Path(
    os.environ.get("AGY_BIN", "/opt/dsh-executors/bin/agy-native")
)
AGY_CLI_BIN = pathlib.Path(os.environ.get("AGY_CLI_BIN", "/usr/local/bin/agy"))

ALLOWED_CLI_IDS = ("opencode", "agy")

BACKUP_NAME_PATTERNS: dict[str, re.Pattern[str]] = {
    "opencode": re.compile(r"^opencode\.bak-[A-Za-z0-9._-]+$"),
    "agy": re.compile(r"^agy-native\.bak-[A-Za-z0-9._-]+$"),
}

SEMVER_RE = re.compile(r"\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)\b")
SAFE_VERSION_CHARS_RE = re.compile(r"[^A-Za-z0-9._-]+")
BACKUP_TS_SUFFIX_RE = re.compile(r"-\d{14}$")

MAX_REQUEST_BODY_BYTES = 64 * 1024

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
LOGGER = logging.getLogger(SERVICE_NAME)


def utc_now_iso() -> str:
    return (
        datetime.datetime.now(datetime.timezone.utc)
        .isoformat(timespec="seconds")
        .replace("+00:00", "Z")
    )


def get_proxy_url() -> str:
    return (
        os.environ.get("HTTPS_PROXY")
        or os.environ.get("https_proxy")
        or os.environ.get("HTTP_PROXY")
        or os.environ.get("http_proxy")
        or DEFAULT_PROXY
    ).strip()


def build_proxy_env(extra_path_prefix: str | None = None) -> dict[str, str]:
    env = os.environ.copy()
    proxy = get_proxy_url()
    if proxy:
        env.setdefault("HTTP_PROXY", proxy)
        env.setdefault("HTTPS_PROXY", proxy)
        env.setdefault("http_proxy", proxy)
        env.setdefault("https_proxy", proxy)
    if extra_path_prefix:
        cur_path = env.get("PATH", "")
        parts = [p for p in cur_path.split(os.pathsep) if p]
        if extra_path_prefix not in parts:
            env["PATH"] = f"{extra_path_prefix}{os.pathsep}{cur_path}" if cur_path else extra_path_prefix
    return env


def run_cmd(
    cmd: list[str],
    *,
    env: dict[str, str] | None = None,
    timeout: int = 30,
) -> tuple[int, str, str]:
    try:
        proc = subprocess.run(
            cmd,
            shell=False,
            capture_output=True,
            text=True,
            timeout=timeout,
            env=env,
        )
        return proc.returncode, (proc.stdout or "").strip(), (proc.stderr or "").strip()
    except subprocess.TimeoutExpired as exc:
        out = (exc.stdout or "").strip() if isinstance(exc.stdout, str) else ""
        err = (exc.stderr or "").strip() if isinstance(exc.stderr, str) else ""
        return 124, out, f"command timed out after {timeout}s" + (f": {err}" if err else "")
    except FileNotFoundError as exc:
        return 127, "", f"executable not found: {exc}"
    except Exception as exc:
        return 1, "", str(exc)


def extract_version(raw: str) -> str:
    text = (raw or "").strip()
    if not text:
        return ""
    match = SEMVER_RE.search(text)
    if match:
        return match.group(1)
    first_line = next((line.strip() for line in text.splitlines() if line.strip()), "")
    return first_line[:80]


def _parse_semver_key(ver: str) -> tuple[int, int, int, int, str] | None:
    m = SEMVER_RE.search(ver or "")
    if not m:
        return None
    core = m.group(1).split("+", 1)[0]
    if "-" in core:
        num_part, pre = core.split("-", 1)
        is_release = 0
    else:
        num_part, pre = core, ""
        is_release = 1
    parts = num_part.split(".")
    if len(parts) != 3:
        return None
    try:
        return (int(parts[0]), int(parts[1]), int(parts[2]), is_release, pre)
    except ValueError:
        return None


def is_newer_version(current_ver: str, latest_ver: str) -> bool:
    cur = (current_ver or "").strip()
    lat = (latest_ver or "").strip()
    if not lat:
        return False
    if not cur:
        return True
    if cur == lat:
        return False
    cur_key = _parse_semver_key(cur)
    lat_key = _parse_semver_key(lat)
    if cur_key is not None and lat_key is not None:
        return lat_key > cur_key
    return cur != lat


def is_elf64_binary(path: pathlib.Path) -> bool:
    try:
        if not path.is_file() or path.is_symlink():
            return False
        with path.open("rb") as fh:
            magic = fh.read(5)
        return magic == b"\x7fELF\x02"
    except OSError:
        return False


def check_pgrep_patterns(patterns: list[str]) -> bool:
    my_pid = os.getpid()
    for pat in patterns:
        rc, stdout, _ = run_cmd(["pgrep", "-f", pat], timeout=5)
        if rc == 0 and stdout:
            pids = [p.strip() for p in stdout.splitlines() if p.strip().isdigit()]
            if any(int(p) != my_pid for p in pids):
                return True
    return False


def make_backup_path(binary_path: pathlib.Path, current_ver: str) -> pathlib.Path:
    safe_ver = SAFE_VERSION_CHARS_RE.sub("-", (current_ver or "").strip()).strip(".-")
    if not safe_ver:
        safe_ver = "unknown"
    candidate = binary_path.parent / f"{binary_path.name}.bak-{safe_ver}"
    if not candidate.exists():
        return candidate
    ts = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d%H%M%S")
    return binary_path.parent / f"{binary_path.name}.bak-{safe_ver}-{ts}"


def list_backups(binary_path: pathlib.Path, cli_id: str) -> list[dict[str, Any]]:
    pattern = BACKUP_NAME_PATTERNS[cli_id]
    prefix = f"{binary_path.name}.bak-"
    parent = binary_path.parent
    if not parent.is_dir():
        return []
    items: list[tuple[float, dict[str, Any]]] = []
    try:
        for entry in parent.iterdir():
            name = entry.name
            if not pattern.fullmatch(name):
                continue
            try:
                st = entry.stat()
            except OSError:
                continue
            if not entry.is_file():
                continue
            raw_ver = name[len(prefix) :] if name.startswith(prefix) else ""
            ver = BACKUP_TS_SUFFIX_RE.sub("", raw_ver)
            mtime_iso = (
                datetime.datetime.fromtimestamp(st.st_mtime, tz=datetime.timezone.utc)
                .isoformat(timespec="seconds")
                .replace("+00:00", "Z")
            )
            items.append(
                (
                    st.st_mtime,
                    {
                        "name": name,
                        "version": ver or raw_ver,
                        "sizeBytes": st.st_size,
                        "mtime": mtime_iso,
                    },
                )
            )
    except OSError:
        return []
    items.sort(key=lambda pair: pair[0], reverse=True)
    return [item for _, item in items]


def atomic_copy_executable(src: pathlib.Path, dst: pathlib.Path, suffix: str = ".new") -> None:
    tmp_dst = dst.parent / f"{dst.name}{suffix}"
    try:
        shutil.copy2(src, tmp_dst)
        os.chmod(tmp_dst, 0o755)
        os.replace(tmp_dst, dst)
    finally:
        if tmp_dst.exists():
            try:
                tmp_dst.unlink()
            except OSError:
                pass


def resolve_safe_backup_path(binary_path: pathlib.Path, cli_id: str, backup_name: str) -> pathlib.Path:
    pattern = BACKUP_NAME_PATTERNS.get(cli_id)
    if not pattern or not isinstance(backup_name, str) or not pattern.fullmatch(backup_name):
        raise ValueError(f"无效的备份文件名: {backup_name}")
    parent_resolved = binary_path.parent.resolve()
    candidate = (binary_path.parent / backup_name).resolve()
    if candidate.parent != parent_resolved:
        raise ValueError("检测到非法路径穿越")
    if not candidate.is_file():
        raise FileNotFoundError(f"备份文件不存在: {backup_name}")
    return candidate


def locate_opencode_elf() -> pathlib.Path | None:
    base = OPENCODE_NODE_MODULES_DIR
    hoisted_parent = base.parent
    preferred_candidates = [
        base / "node_modules" / "opencode-linux-x64" / "bin" / "opencode",
        base / "node_modules" / "opencode-linux-x64-baseline" / "bin" / "opencode",
        base / "node_modules" / "opencode-linux-x64-musl" / "bin" / "opencode",
        hoisted_parent / "opencode-linux-x64" / "bin" / "opencode",
        hoisted_parent / "opencode-linux-x64-baseline" / "bin" / "opencode",
        hoisted_parent / "opencode-linux-x64-musl" / "bin" / "opencode",
        base / "bin" / "opencode",
    ]
    for cand in preferred_candidates:
        if is_elf64_binary(cand):
            return cand

    search_roots = [base]
    if hoisted_parent.is_dir():
        for child in sorted(hoisted_parent.iterdir()):
            if child.is_dir() and child.name.startswith("opencode-linux-"):
                search_roots.append(child)

    for root in search_roots:
        if not root.is_dir():
            continue
        for dirpath, _, filenames in os.walk(root):
            for fname in filenames:
                if fname == "opencode" or fname.startswith("opencode-"):
                    fpath = pathlib.Path(dirpath) / fname
                    if is_elf64_binary(fpath):
                        return fpath
    return None


class StateStore:
    def __init__(self, state_file: pathlib.Path) -> None:
        self.state_file = state_file
        self._lock = threading.Lock()

    def load(self) -> dict[str, Any]:
        with self._lock:
            if not self.state_file.is_file():
                return {"clis": {}}
            try:
                data = json.loads(self.state_file.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    data.setdefault("clis", {})
                    return data
            except Exception as exc:
                LOGGER.warning("Failed to read state file %s: %s", self.state_file, exc)
            return {"clis": {}}

    def update_cli(self, cli_id: str, patch: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            data: dict[str, Any] = {"clis": {}}
            if self.state_file.is_file():
                try:
                    loaded = json.loads(self.state_file.read_text(encoding="utf-8"))
                    if isinstance(loaded, dict):
                        data = loaded
                except Exception:
                    pass
            clis = data.setdefault("clis", {})
            entry = clis.setdefault(cli_id, {})
            entry.update(patch)
            data["updatedAt"] = utc_now_iso()
            try:
                self.state_file.parent.mkdir(parents=True, exist_ok=True)
                tmp = self.state_file.with_suffix(".tmp")
                tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
                os.replace(tmp, self.state_file)
            except Exception as exc:
                LOGGER.warning("Failed to persist state file %s: %s", self.state_file, exc)
            return entry


class CliUpdaterManager:
    def __init__(self, state_file: pathlib.Path) -> None:
        self.state = StateStore(state_file)
        self.locks: dict[str, threading.Lock] = {
            cli_id: threading.Lock() for cli_id in ALLOWED_CLI_IDS
        }

    # -------------------- OpenCode --------------------

    def _opencode_current_version(self) -> tuple[str, str]:
        rc, out, err = run_cmd([str(OPENCODE_BIN), "--version"], timeout=15)
        if rc != 0:
            return "", err or out or f"exit={rc}"
        return extract_version(out or err), ""

    def _opencode_check_latest(self) -> dict[str, Any]:
        proxy = get_proxy_url()
        handlers: list[Any] = []
        if proxy:
            handlers.append(urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
        opener = urllib.request.build_opener(*handlers)
        req = urllib.request.Request(
            "https://registry.npmjs.org/opencode-ai/latest",
            headers={
                "Accept": "application/json",
                "User-Agent": f"{SERVICE_NAME}/1.0",
            },
        )
        registry_err = ""
        try:
            with opener.open(req, timeout=20) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
                ver = str(payload.get("version") or "").strip()
                if ver:
                    return {
                        "latestVersion": ver,
                        "checkSupported": True,
                        "checkSource": "npmjs_registry",
                        "checkNote": "",
                    }
                registry_err = "registry response missing version field"
        except Exception as exc:
            registry_err = str(exc)

        npm_bin = OPENCODE_NODE_BIN_DIR / "npm"
        env = build_proxy_env(str(OPENCODE_NODE_BIN_DIR))
        rc, out, err = run_cmd([str(npm_bin), "view", "opencode-ai", "version"], env=env, timeout=30)
        if rc == 0 and out:
            ver = extract_version(out)
            if ver:
                return {
                    "latestVersion": ver,
                    "checkSupported": True,
                    "checkSource": "npm_view",
                    "checkNote": "",
                }
        raise RuntimeError(
            f"检查 opencode 最新版失败: registry={registry_err}; npm_view={err or out or rc}"
        )

    def _opencode_busy_check(self) -> tuple[bool, str]:
        if check_pgrep_patterns(["acp-run opencode/"]):
            return True, "opencode 正在执行对话任务"
        return False, ""

    def _opencode_upgrade(self, *, force: bool = False) -> dict[str, Any]:
        lock = self.locks["opencode"]
        if not lock.acquire(blocking=False):
            return {
                "ok": False,
                "statusCode": 409,
                "cliId": "opencode",
                "busy": True,
                "error": "opencode 正在执行升级或回滚操作，请稍后再试",
            }
        try:
            cur_ver, _ = self._opencode_current_version()
            busy, busy_reason = self._opencode_busy_check()
            if busy and not force:
                return {
                    "ok": True,
                    "cliId": "opencode",
                    "skippedBusy": True,
                    "reason": busy_reason,
                    "previousVersion": cur_ver,
                    "newVersion": cur_ver,
                }

            dst = OPENCODE_BIN
            if not dst.is_file():
                return {
                    "ok": False,
                    "cliId": "opencode",
                    "rolledBack": False,
                    "error": f"当前二进制不存在: {dst}",
                }

            bak_path = make_backup_path(dst, cur_ver)
            shutil.copy2(dst, bak_path)
            os.chmod(bak_path, 0o755)

            npm_bin = OPENCODE_NODE_BIN_DIR / "npm"
            env = build_proxy_env(str(OPENCODE_NODE_BIN_DIR))
            rc, out, err = run_cmd(
                [str(npm_bin), "install", "-g", "opencode-ai@latest"],
                env=env,
                timeout=240,
            )
            if rc != 0:
                return {
                    "ok": False,
                    "cliId": "opencode",
                    "rolledBack": False,
                    "previousVersion": cur_ver,
                    "newVersion": cur_ver,
                    "backupName": bak_path.name,
                    "error": f"npm install 失败 (rc={rc}): {(err or out)[-400:]}",
                }

            elf_src = locate_opencode_elf()
            if elf_src is None:
                return {
                    "ok": False,
                    "cliId": "opencode",
                    "rolledBack": False,
                    "previousVersion": cur_ver,
                    "newVersion": cur_ver,
                    "backupName": bak_path.name,
                    "error": f"未在 {OPENCODE_NODE_MODULES_DIR} 中找到 ELF 64-bit opencode 二进制",
                }

            tmp_dst = dst.parent / f"{dst.name}.new"
            replaced = False
            try:
                shutil.copy2(elf_src, tmp_dst)
                os.chmod(tmp_dst, 0o755)

                rc_smoke, smoke_out, smoke_err = run_cmd([str(tmp_dst), "--version"], timeout=15)
                if rc_smoke != 0:
                    raise RuntimeError(
                        f"新版本 --version 冒烟失败 (rc={rc_smoke}): {smoke_err or smoke_out}"
                    )
                new_ver = extract_version(smoke_out or smoke_err)
                if not new_ver:
                    raise RuntimeError("新版本 --version 未返回有效版本号")

                os.replace(tmp_dst, dst)
                replaced = True

                # Verify execution under service user `dsh-oc`
                rc_su, su_out, su_err = run_cmd(
                    [
                        "su",
                        "-s",
                        "/bin/bash",
                        OPENCODE_SMOKE_USER,
                        "-c",
                        f"{dst} --version",
                    ],
                    timeout=15,
                )
                if rc_su != 0:
                    raise RuntimeError(
                        f"{OPENCODE_SMOKE_USER} 执行冒烟失败 (rc={rc_su}): {su_err or su_out}"
                    )

                # Best-effort model catalog refresh
                models_refreshed = False
                refresh_note = ""
                if OPENCODE_REFRESH_MODELS_BIN.is_file():
                    rc_ref, ref_out, ref_err = run_cmd(
                        [str(OPENCODE_REFRESH_MODELS_BIN)],
                        env=env,
                        timeout=30,
                    )
                    models_refreshed = rc_ref == 0
                    if not models_refreshed:
                        refresh_note = (ref_err or ref_out or f"rc={rc_ref}")[:240]

                now = utc_now_iso()
                self.state.update_cli(
                    "opencode",
                    {
                        "currentVersion": new_ver,
                        "latestVersion": new_ver,
                        "hasUpdate": False,
                        "lastUpgradedAt": now,
                        "lastBackupName": bak_path.name,
                    },
                )
                return {
                    "ok": True,
                    "cliId": "opencode",
                    "upgraded": new_ver != cur_ver,
                    "previousVersion": cur_ver,
                    "newVersion": new_ver,
                    "backupName": bak_path.name,
                    "modelsRefreshed": models_refreshed,
                    "refreshNote": refresh_note,
                    "smokeOutput": su_out or smoke_out,
                    "upgradedAt": now,
                }
            except Exception as exc:
                if tmp_dst.exists():
                    try:
                        tmp_dst.unlink()
                    except OSError:
                        pass
                rolled_back = False
                rollback_err = ""
                if replaced:
                    try:
                        atomic_copy_executable(bak_path, dst, suffix=".restore")
                        rolled_back = True
                    except Exception as rb_exc:
                        rollback_err = str(rb_exc)
                return {
                    "ok": False,
                    "cliId": "opencode",
                    "rolledBack": rolled_back,
                    "previousVersion": cur_ver,
                    "newVersion": cur_ver if rolled_back else "",
                    "backupName": bak_path.name,
                    "error": str(exc) + (f"; rollback failed: {rollback_err}" if rollback_err else ""),
                }
        finally:
            lock.release()

    def _opencode_rollback(self, backup_name: str) -> dict[str, Any]:
        dst = OPENCODE_BIN
        bak_path = resolve_safe_backup_path(dst, "opencode", backup_name)
        lock = self.locks["opencode"]
        if not lock.acquire(blocking=False):
            return {
                "ok": False,
                "statusCode": 409,
                "cliId": "opencode",
                "busy": True,
                "error": "opencode 正在执行升级或回滚操作，请稍后再试",
            }
        try:
            prev_ver, _ = self._opencode_current_version()
            tmp_dst = dst.parent / f"{dst.name}.rollback"
            try:
                shutil.copy2(bak_path, tmp_dst)
                os.chmod(tmp_dst, 0o755)
                rc_smoke, smoke_out, smoke_err = run_cmd([str(tmp_dst), "--version"], timeout=15)
                if rc_smoke != 0:
                    raise RuntimeError(
                        f"备份二进制 --version 校验失败 (rc={rc_smoke}): {smoke_err or smoke_out}"
                    )
                os.replace(tmp_dst, dst)
            finally:
                if tmp_dst.exists():
                    try:
                        tmp_dst.unlink()
                    except OSError:
                        pass

            new_ver, ver_err = self._opencode_current_version()
            if not new_ver:
                return {
                    "ok": False,
                    "cliId": "opencode",
                    "rolledBack": False,
                    "backupName": backup_name,
                    "previousVersion": prev_ver,
                    "error": f"回滚后版本校验失败: {ver_err}",
                }

            now = utc_now_iso()
            self.state.update_cli(
                "opencode",
                {
                    "currentVersion": new_ver,
                    "lastRolledBackAt": now,
                },
            )
            return {
                "ok": True,
                "cliId": "opencode",
                "rolledBack": True,
                "backupName": backup_name,
                "previousVersion": prev_ver,
                "newVersion": new_ver,
                "rolledBackAt": now,
            }
        finally:
            lock.release()

    # -------------------- Agy --------------------

    def _agy_current_version(self) -> tuple[str, str]:
        rc, out, err = run_cmd([str(AGY_CLI_BIN), "--version"], timeout=15)
        if rc != 0:
            return "", err or out or f"exit={rc}"
        return extract_version(out or err), ""

    def _agy_check_latest(self, current_ver: str) -> dict[str, Any]:
        env = build_proxy_env()
        rc, out, err = run_cmd([str(AGY_CLI_BIN), "update", "--check"], env=env, timeout=20)
        combined = "\n".join(part for part in (out, err) if part).strip()
        if rc == 0 and combined:
            matches = SEMVER_RE.findall(combined)
            if matches:
                # Prefer a semver different from current if multiple versions printed (e.g. current -> latest)
                latest = next((m for m in reversed(matches) if m != current_ver), matches[-1])
                return {
                    "latestVersion": latest,
                    "checkSupported": True,
                    "checkSource": "agy_update_check",
                    "checkNote": "",
                }
        return {
            "latestVersion": current_ver,
            "checkSupported": False,
            "checkSource": "agy_local_fallback",
            "checkNote": "agy 仅支持执行 update 尝试拉取新版",
        }

    def _agy_busy_check(self) -> tuple[bool, str]:
        if check_pgrep_patterns(["acp-run antigravity/", "acp-run google"]):
            return True, "agy 正在执行对话任务"
        return False, ""

    def _agy_upgrade(self, *, force: bool = False) -> dict[str, Any]:
        lock = self.locks["agy"]
        if not lock.acquire(blocking=False):
            return {
                "ok": False,
                "statusCode": 409,
                "cliId": "agy",
                "busy": True,
                "error": "agy 正在执行升级或回滚操作，请稍后再试",
            }
        try:
            cur_ver, _ = self._agy_current_version()
            busy, busy_reason = self._agy_busy_check()
            if busy and not force:
                return {
                    "ok": True,
                    "cliId": "agy",
                    "skippedBusy": True,
                    "reason": busy_reason,
                    "previousVersion": cur_ver,
                    "newVersion": cur_ver,
                }

            dst = AGY_BIN
            if not dst.is_file():
                return {
                    "ok": False,
                    "cliId": "agy",
                    "rolledBack": False,
                    "error": f"当前二进制不存在: {dst}",
                }

            bak_path = make_backup_path(dst, cur_ver)
            shutil.copy2(dst, bak_path)
            os.chmod(bak_path, 0o755)

            env = build_proxy_env()
            rc, out, err = run_cmd([str(AGY_CLI_BIN), "update"], env=env, timeout=180)
            rc_ver, ver_out, ver_err = run_cmd([str(AGY_CLI_BIN), "--version"], timeout=15)
            new_ver = extract_version(ver_out or ver_err) if rc_ver == 0 else ""

            if rc != 0 or rc_ver != 0 or not new_ver:
                rolled_back = False
                rollback_err = ""
                try:
                    atomic_copy_executable(bak_path, dst, suffix=".restore")
                    rolled_back = True
                except Exception as rb_exc:
                    rollback_err = str(rb_exc)
                err_msg = (
                    f"agy update 失败 (rc={rc}): {(err or out)[-300:]}"
                    if rc != 0
                    else f"agy --version 冒烟失败 (rc={rc_ver}): {ver_err or ver_out}"
                )
                return {
                    "ok": False,
                    "cliId": "agy",
                    "rolledBack": rolled_back,
                    "previousVersion": cur_ver,
                    "newVersion": cur_ver if rolled_back else "",
                    "backupName": bak_path.name,
                    "error": err_msg + (f"; rollback failed: {rollback_err}" if rollback_err else ""),
                }

            now = utc_now_iso()
            self.state.update_cli(
                "agy",
                {
                    "currentVersion": new_ver,
                    "latestVersion": new_ver,
                    "hasUpdate": False,
                    "lastUpgradedAt": now,
                    "lastBackupName": bak_path.name,
                },
            )
            return {
                "ok": True,
                "cliId": "agy",
                "upgraded": new_ver != cur_ver,
                "previousVersion": cur_ver,
                "newVersion": new_ver,
                "backupName": bak_path.name,
                "output": (out or err)[-500:],
                "upgradedAt": now,
            }
        finally:
            lock.release()

    def _agy_rollback(self, backup_name: str) -> dict[str, Any]:
        dst = AGY_BIN
        bak_path = resolve_safe_backup_path(dst, "agy", backup_name)
        lock = self.locks["agy"]
        if not lock.acquire(blocking=False):
            return {
                "ok": False,
                "statusCode": 409,
                "cliId": "agy",
                "busy": True,
                "error": "agy 正在执行升级或回滚操作，请稍后再试",
            }
        try:
            prev_ver, _ = self._agy_current_version()
            atomic_copy_executable(bak_path, dst, suffix=".rollback")
            new_ver, ver_err = self._agy_current_version()
            if not new_ver:
                return {
                    "ok": False,
                    "cliId": "agy",
                    "rolledBack": False,
                    "backupName": backup_name,
                    "previousVersion": prev_ver,
                    "error": f"回滚后 /usr/local/bin/agy --version 校验失败: {ver_err}",
                }
            now = utc_now_iso()
            self.state.update_cli(
                "agy",
                {
                    "currentVersion": new_ver,
                    "lastRolledBackAt": now,
                },
            )
            return {
                "ok": True,
                "cliId": "agy",
                "rolledBack": True,
                "backupName": backup_name,
                "previousVersion": prev_ver,
                "newVersion": new_ver,
                "rolledBackAt": now,
            }
        finally:
            lock.release()

    # -------------------- Public API --------------------

    def get_cli_status(self, cli_id: str, saved_state: dict[str, Any] | None = None) -> dict[str, Any]:
        saved = (saved_state or self.state.load()).get("clis", {}).get(cli_id, {})
        if cli_id == "opencode":
            cur_ver, ver_err = self._opencode_current_version()
            busy, busy_reason = self._opencode_busy_check()
            binary_path = OPENCODE_BIN
            name = "OpenCode"
        elif cli_id == "agy":
            cur_ver, ver_err = self._agy_current_version()
            busy, busy_reason = self._agy_busy_check()
            binary_path = AGY_BIN
            name = "Antigravity (agy)"
        else:
            raise ValueError(f"不支持的 CLI: {cli_id}")

        latest_ver = str(saved.get("latestVersion") or cur_ver or "")
        has_update = is_newer_version(cur_ver, latest_ver) if saved.get("latestVersion") else False
        return {
            "id": cli_id,
            "name": name,
            "binaryPath": str(binary_path),
            "installed": binary_path.is_file(),
            "currentVersion": cur_ver,
            "versionError": ver_err,
            "latestVersion": latest_ver,
            "hasUpdate": has_update,
            "checkSupported": saved.get("checkSupported", cli_id == "opencode"),
            "checkNote": str(saved.get("checkNote") or ""),
            "lastCheckedAt": str(saved.get("lastCheckedAt") or ""),
            "lastUpgradedAt": str(saved.get("lastUpgradedAt") or ""),
            "lastRolledBackAt": str(saved.get("lastRolledBackAt") or ""),
            "busy": busy,
            "busyReason": busy_reason,
            "upgrading": self.locks[cli_id].locked(),
            "backups": list_backups(binary_path, cli_id),
        }

    def get_status(self) -> dict[str, Any]:
        saved = self.state.load()
        clis = [self.get_cli_status(cid, saved) for cid in ALLOWED_CLI_IDS]
        return {
            "ok": True,
            "service": SERVICE_NAME,
            "checkedAt": utc_now_iso(),
            "clis": clis,
        }

    def check(self, cli_id: str | None = None) -> dict[str, Any]:
        targets = ALLOWED_CLI_IDS if not cli_id or cli_id == "all" else (cli_id,)
        for tid in targets:
            if tid not in ALLOWED_CLI_IDS:
                raise ValueError(f"不支持的 CLI: {tid}")

        now = utc_now_iso()
        results: list[dict[str, Any]] = []
        for tid in targets:
            if tid == "opencode":
                cur_ver, ver_err = self._opencode_current_version()
                try:
                    info = self._opencode_check_latest()
                    latest_ver = info["latestVersion"]
                    check_error = ""
                except Exception as exc:
                    info = {
                        "latestVersion": cur_ver,
                        "checkSupported": True,
                        "checkSource": "error",
                        "checkNote": "",
                    }
                    latest_ver = cur_ver
                    check_error = str(exc)
            else:
                cur_ver, ver_err = self._agy_current_version()
                info = self._agy_check_latest(cur_ver)
                latest_ver = info["latestVersion"]
                check_error = ""

            has_update = (not check_error) and is_newer_version(cur_ver, latest_ver)
            self.state.update_cli(
                tid,
                {
                    "currentVersion": cur_ver,
                    "latestVersion": latest_ver,
                    "hasUpdate": has_update,
                    "checkSupported": info.get("checkSupported", False),
                    "checkSource": info.get("checkSource", ""),
                    "checkNote": info.get("checkNote", ""),
                    "checkError": check_error,
                    "lastCheckedAt": now,
                },
            )
            item = self.get_cli_status(tid)
            if check_error:
                item["checkError"] = check_error
            if ver_err:
                item["versionError"] = ver_err
            results.append(item)

        return {
            "ok": True,
            "service": SERVICE_NAME,
            "checkedAt": now,
            "clis": results,
        }

    def upgrade(self, cli_id: str, *, force: bool = False) -> dict[str, Any]:
        if cli_id == "opencode":
            return self._opencode_upgrade(force=force)
        if cli_id == "agy":
            return self._agy_upgrade(force=force)
        raise ValueError(f"不支持的 CLI: {cli_id}")

    def rollback(self, cli_id: str, backup_name: str) -> dict[str, Any]:
        if cli_id == "opencode":
            return self._opencode_rollback(backup_name)
        if cli_id == "agy":
            return self._agy_rollback(backup_name)
        raise ValueError(f"不支持的 CLI: {cli_id}")


def load_auth_token() -> str:
    env_token = os.environ.get("CLI_UPDATER_TOKEN", "").strip()
    if env_token:
        return env_token
    token_file = pathlib.Path(os.environ.get("CLI_UPDATER_TOKEN_FILE", DEFAULT_TOKEN_FILE))
    try:
        if token_file.is_file():
            return token_file.read_text(encoding="utf-8").strip()
    except OSError as exc:
        LOGGER.error("Cannot read token file %s: %s", token_file, exc)
    return ""


def make_handler(manager: CliUpdaterManager, expected_token: str) -> type[http.server.BaseHTTPRequestHandler]:
    class UpdaterRequestHandler(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args: Any) -> None:
            LOGGER.info("%s - %s", self.address_string(), fmt % args)

        def _send_json(self, status_code: int, payload: dict[str, Any]) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status_code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _require_auth(self) -> bool:
            if not expected_token:
                self._send_json(503, {"ok": False, "error": "Daemon token not configured"})
                return False
            auth_header = self.headers.get("Authorization", "")
            prefix = "Bearer "
            if not auth_header.startswith(prefix):
                self._send_json(401, {"ok": False, "error": "Unauthorized"})
                return False
            provided = auth_header[len(prefix) :].strip()
            if not provided or not hmac.compare_digest(provided, expected_token):
                self._send_json(401, {"ok": False, "error": "Unauthorized"})
                return False
            return True

        def _read_json_body(self) -> dict[str, Any]:
            raw_len = self.headers.get("Content-Length")
            if not raw_len:
                return {}
            try:
                length = int(raw_len)
            except ValueError as exc:
                raise ValueError("Invalid Content-Length") from exc
            if length < 0 or length > MAX_REQUEST_BODY_BYTES:
                raise ValueError("Request body too large")
            if length == 0:
                return {}
            raw = self.rfile.read(length)
            if not raw:
                return {}
            parsed = json.loads(raw.decode("utf-8"))
            if not isinstance(parsed, dict):
                raise ValueError("JSON body must be an object")
            return parsed

        def do_GET(self) -> None:  # noqa: N802
            path = self.path.split("?", 1)[0]
            if path == "/healthz":
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "service": SERVICE_NAME,
                        "timestamp": utc_now_iso(),
                    },
                )
                return

            if not self._require_auth():
                return

            if path == "/status":
                try:
                    self._send_json(200, manager.get_status())
                except Exception as exc:
                    self._send_json(500, {"ok": False, "error": str(exc)})
                return

            self._send_json(404, {"ok": False, "error": f"Not found: GET {path}"})

        def do_POST(self) -> None:  # noqa: N802
            path = self.path.split("?", 1)[0]
            if not self._require_auth():
                return

            try:
                body = self._read_json_body()
            except ValueError as exc:
                self._send_json(400, {"ok": False, "error": str(exc)})
                return
            except json.JSONDecodeError:
                self._send_json(400, {"ok": False, "error": "Invalid JSON body"})
                return

            if path == "/check":
                cli_id = str(body.get("cliId") or "").strip() or None
                try:
                    result = manager.check(cli_id)
                    self._send_json(200, result)
                except ValueError as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                except Exception as exc:
                    self._send_json(500, {"ok": False, "error": str(exc)})
                return

            if path == "/upgrade":
                cli_id = str(body.get("cliId") or "").strip()
                force = bool(body.get("force", False))
                if cli_id not in ALLOWED_CLI_IDS:
                    self._send_json(400, {"ok": False, "error": f"不支持的 CLI: {cli_id}"})
                    return
                try:
                    result = manager.upgrade(cli_id, force=force)
                    code = int(result.pop("statusCode", 200 if result.get("ok") else 500))
                    self._send_json(code, result)
                except ValueError as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                except Exception as exc:
                    self._send_json(500, {"ok": False, "error": str(exc)})
                return

            if path == "/rollback":
                cli_id = str(body.get("cliId") or "").strip()
                backup_name = str(body.get("backupName") or "").strip()
                if cli_id not in ALLOWED_CLI_IDS:
                    self._send_json(400, {"ok": False, "error": f"不支持的 CLI: {cli_id}"})
                    return
                try:
                    result = manager.rollback(cli_id, backup_name)
                    code = int(result.pop("statusCode", 200 if result.get("ok") else 500))
                    self._send_json(code, result)
                except ValueError as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                except FileNotFoundError as exc:
                    self._send_json(404, {"ok": False, "error": str(exc)})
                except Exception as exc:
                    self._send_json(500, {"ok": False, "error": str(exc)})
                return

            self._send_json(404, {"ok": False, "error": f"Not found: POST {path}"})

    return UpdaterRequestHandler


def main() -> int:
    bind_host = (
        os.environ.get("CLI_UPDATER_BIND")
        or os.environ.get("CLI_UPDATER_HOST")
        or DEFAULT_BIND
    ).strip() or DEFAULT_BIND
    try:
        port = int(os.environ.get("CLI_UPDATER_PORT", str(DEFAULT_PORT)))
    except ValueError:
        LOGGER.error("Invalid CLI_UPDATER_PORT")
        return 2

    token = load_auth_token()
    if not token:
        LOGGER.error(
            "No Bearer token found. Set CLI_UPDATER_TOKEN or populate %s.",
            os.environ.get("CLI_UPDATER_TOKEN_FILE", DEFAULT_TOKEN_FILE),
        )
        return 2

    state_file = pathlib.Path(os.environ.get("CLI_UPDATER_STATE_FILE", DEFAULT_STATE_FILE))
    manager = CliUpdaterManager(state_file=state_file)
    handler_cls = make_handler(manager, token)
    server = http.server.ThreadingHTTPServer((bind_host, port), handler_cls)
    server.daemon_threads = True

    def _shutdown(signum: int, _frame: Any) -> None:
        LOGGER.info("Received signal %s, shutting down...", signum)
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGINT, _shutdown)
    signal.signal(signal.SIGTERM, _shutdown)

    LOGGER.info("%s listening on http://%s:%d", SERVICE_NAME, bind_host, port)
    try:
        server.serve_forever()
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
