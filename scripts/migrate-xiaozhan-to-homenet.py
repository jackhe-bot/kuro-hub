#!/usr/bin/env python3
"""Idempotent migration script from legacy Xiaozhan (栖序) SQLite DBs to HomeNet Hub Personal Space.

Usage:
  python3 scripts/migrate-xiaozhan-to-homenet.py \
    --xiaozhan-dir /path/to/xiaozhan/data \
    --homenet-db /path/to/homenet-hub/data/homenet-hub.sqlite \
    --attachments-dir /path/to/homenet-hub/data/personal-attachments \
    --username admin \
    [--dry-run]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import mimetypes
import os
import re
import shutil
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

PERSONAL_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS personal_notes (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  occurred_at TEXT NOT NULL,
  location TEXT NOT NULL DEFAULT '',
  images_json TEXT NOT NULL DEFAULT '[]',
  archived_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_personal_notes_occurred ON personal_notes(occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_personal_notes_status ON personal_notes(deleted_at, archived_at, occurred_at DESC);

CREATE TABLE IF NOT EXISTS personal_ledger_categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  base_kind TEXT NOT NULL DEFAULT 'lend',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS personal_ledger_groups (
  id TEXT PRIMARY KEY,
  person TEXT NOT NULL,
  name TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  member_ids_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_personal_ledger_groups_person ON personal_ledger_groups(person);

CREATE TABLE IF NOT EXISTS personal_ledger_group_payments (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  person TEXT NOT NULL,
  amount INTEGER NOT NULL,
  date TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL DEFAULT '其他',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  revoked_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_personal_ledger_gp_group ON personal_ledger_group_payments(group_id);

CREATE TABLE IF NOT EXISTS personal_ledger_entries (
  id TEXT PRIMARY KEY,
  person TEXT NOT NULL,
  kind TEXT NOT NULL,
  amount INTEGER NOT NULL,
  date TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL DEFAULT '其他',
  note TEXT NOT NULL DEFAULT '',
  images_json TEXT NOT NULL DEFAULT '[]',
  parent_id TEXT NOT NULL DEFAULT '',
  category_id TEXT NOT NULL DEFAULT '',
  group_id TEXT NOT NULL DEFAULT '',
  group_payment_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_personal_ledger_entries_person ON personal_ledger_entries(person);
CREATE INDEX IF NOT EXISTS idx_personal_ledger_entries_date ON personal_ledger_entries(date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_personal_ledger_entries_group ON personal_ledger_entries(group_id);
CREATE INDEX IF NOT EXISTS idx_personal_ledger_entries_gp ON personal_ledger_entries(group_payment_id);
CREATE INDEX IF NOT EXISTS idx_personal_ledger_entries_parent ON personal_ledger_entries(parent_id);

CREATE TABLE IF NOT EXISTS personal_attachments (
  id TEXT PRIMARY KEY,
  module TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  storage_relpath TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_personal_attachments_module ON personal_attachments(module);

CREATE TABLE IF NOT EXISTS personal_security (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
"""

MIME_TO_EXT = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif",
}

VALID_LEDGER_KINDS = {"lend", "collect", "borrow", "repay", "gift_out", "gift_in"}


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def normalize_iso_timestamp(val: Any, fallback: str = "") -> str:
    if val is None or isinstance(val, bool):
        return fallback
    if isinstance(val, (int, float)):
        ts = float(val)
        if ts <= 0:
            return fallback
        if ts > 1e12:
            ts /= 1000.0
        return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    s = str(val).strip()
    if not s or s in ("0", "false", "False"):
        return fallback
    if re.fullmatch(r"\d+(?:\.\d+)?", s):
        ts = float(s)
        if ts <= 0:
            return fallback
        if ts > 1e12:
            ts /= 1000.0
        return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", s):
        return f"{s}T00:00:00.000Z"
    return s


def stable_id(prefix: str, raw_id: Any) -> str:
    raw = str(raw_id).strip()
    safe = re.sub(r"[^A-Za-z0-9._-]", "_", raw)
    if safe != raw or not safe:
        digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:10]
        safe = f"{safe[:32]}_{digest}" if safe else digest
    return f"xz_{prefix}_{safe}"


def open_readonly_sqlite(db_path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(f"file:{db_path.as_posix()}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    return conn


def get_tables(conn: sqlite3.Connection) -> set[str]:
    rows = conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
    return {str(r[0]) for r in rows}


def get_columns(conn: sqlite3.Connection, table: str) -> dict[str, str]:
    rows = conn.execute(f"PRAGMA table_info({table})").fetchall()
    return {str(r["name"]): str(r["type"] or "").upper() for r in rows}


def row_get(row: sqlite3.Row, *keys: str, default: Any = None) -> Any:
    available = row.keys()
    for k in keys:
        if k in available:
            val = row[k]
            if val is not None:
                return val
    return default


def is_deleted_row(row: sqlite3.Row) -> bool:
    cols = row.keys()
    for col in ("deleted_at", "deleted"):
        if col in cols:
            val = row[col]
            if val is not None and str(val).strip() not in ("", "0", "false", "False"):
                return True
    if "is_deleted" in cols:
        val = row["is_deleted"]
        if val is not None and int(val) != 0:
            return True
    return False


def matches_user(row: sqlite3.Row, user_id: str) -> bool:
    if "user_id" not in row.keys():
        return True
    val = row["user_id"]
    if val is None:
        return False
    return str(val).strip() == user_id


def parse_json_list(raw: Any) -> list[Any]:
    if raw is None:
        return []
    if isinstance(raw, list):
        return raw
    s = str(raw).strip()
    if not s:
        return []
    try:
        parsed = json.loads(s)
        return parsed if isinstance(parsed, list) else []
    except Exception:
        return []


def extract_attachment_ref_id(item: Any) -> str | None:
    if isinstance(item, dict):
        for k in ("id", "attachment_id", "attachmentId"):
            if item.get(k):
                return str(item[k]).strip()
        url = str(item.get("url") or "").strip()
        if url:
            item = url
        else:
            return None
    s = str(item).strip()
    if not s:
        return None
    m = re.search(r"/attachments/([^/?#]+)", s)
    if m:
        return m.group(1)
    if "/" not in s and "\\" not in s:
        return s
    return None


def parse_amount_cents(row: sqlite3.Row, col_types: dict[str, str]) -> int:
    cols = row.keys()
    if "amount_cents" in cols and row["amount_cents"] is not None:
        return int(round(float(row["amount_cents"])))
    val = row["amount"] if "amount" in cols else 0
    if val is None:
        return 0
    col_type = col_types.get("amount", "")
    if isinstance(val, float) or any(t in col_type for t in ("REAL", "FLOA", "DOUB", "DEC", "NUM")):
        return int(round(float(val) * 100))
    return int(val)


def normalize_kind(raw_kind: Any, default: str = "lend") -> str:
    k = str(raw_kind or "").strip().lower()
    if k in VALID_LEDGER_KINDS:
        return k
    aliases = {
        "loan_out": "lend",
        "lent": "lend",
        "loan_in": "borrow",
        "borrowed": "borrow",
        "receive": "collect",
        "repayment_in": "collect",
        "repayment_out": "repay",
        "gift": "gift_out",
        "giftout": "gift_out",
        "giftin": "gift_in",
    }
    return aliases.get(k, default)


def locate_user_id(auth_db: Path, username: str) -> str:
    if not auth_db.is_file():
        raise FileNotFoundError(f"auth.sqlite not found at {auth_db}")
    conn = open_readonly_sqlite(auth_db)
    try:
        tables = get_tables(conn)
        if "users" not in tables:
            raise RuntimeError(f"users table not found in {auth_db}")
        cols = get_columns(conn, "users")
        name_col = "username" if "username" in cols else ("name" if "name" in cols else None)
        if not name_col:
            raise RuntimeError(f"No username column found in {auth_db}.users")
        row = conn.execute(
            f"SELECT id, {name_col} FROM users WHERE LOWER({name_col}) = LOWER(?) LIMIT 1",
            (username,),
        ).fetchone()
        if not row:
            raise LookupError(f"User '{username}' not found in {auth_db}")
        return str(row["id"]).strip()
    finally:
        conn.close()


def resolve_attachment_source_file(
    xiaozhan_dir: Path,
    module: str,
    att_row: sqlite3.Row,
) -> Path | None:
    rel_candidates = []
    for key in ("storage_relpath", "storage_path", "file_path", "rel_path", "path", "stored_name", "filename"):
        val = row_get(att_row, key, default="")
        if val:
            rel_candidates.append(str(val).strip())

    search_roots = [
        xiaozhan_dir,
        xiaozhan_dir / module / "attachments",
        xiaozhan_dir / "data" / module / "attachments",
        xiaozhan_dir / "attachments",
        xiaozhan_dir / "uploads",
        xiaozhan_dir / "files",
        xiaozhan_dir / "data",
        xiaozhan_dir / "data" / "attachments",
        xiaozhan_dir / f"{module}_attachments",
        xiaozhan_dir / "attachments" / module,
        xiaozhan_dir / "uploads" / module,
    ]

    for rel in rel_candidates:
        p = Path(rel)
        if p.is_absolute() and p.is_file():
            return p
        cleaned = rel.lstrip("/\\")
        for root in search_roots:
            cand = root / cleaned
            if cand.is_file():
                return cand
            cand_base = root / Path(cleaned).name
            if cand_base.is_file():
                return cand_base
    return None


def detect_ext(mime_type: str, filename: str, src_path: Path | None) -> str:
    m = (mime_type or "").split(";")[0].strip().lower()
    if m in MIME_TO_EXT:
        return MIME_TO_EXT[m]
    for candidate in (filename, src_path.name if src_path else ""):
        ext = Path(candidate).suffix.lstrip(".").lower()
        if ext in ("png", "jpg", "jpeg", "webp", "gif"):
            return "jpg" if ext == "jpeg" else ext
    return "png"


def detect_mime(mime_type: str, ext: str) -> str:
    m = (mime_type or "").split(";")[0].strip().lower()
    if m.startswith("image/"):
        return m
    guessed, _ = mimetypes.guess_type(f"file.{ext}")
    return guessed or "image/png"


def get_existing_ids(conn: sqlite3.Connection | None, table: str) -> set[str]:
    if conn is None:
        return set()
    tables = get_tables(conn)
    if table not in tables:
        return set()
    rows = conn.execute(f"SELECT id FROM {table}").fetchall()
    return {str(r[0]) for r in rows}


def migrate_attachment_rows(
    *,
    module: str,
    prefix: str,
    referenced_ids: set[str],
    att_rows_by_id: dict[str, sqlite3.Row],
    xiaozhan_dir: Path,
    attachments_dir: Path,
    existing_att_ids: set[str],
    target_conn: sqlite3.Connection | None,
    dry_run: bool,
    att_stats: dict[str, Any],
) -> dict[str, str]:
    """Migrate referenced attachments and return map of orig_id -> new_id."""
    id_map: dict[str, str] = {}
    for orig_id in sorted(referenced_ids):
        row = att_rows_by_id.get(orig_id)
        if row is None:
            continue
        new_id = stable_id(prefix, orig_id)
        id_map[orig_id] = new_id
        att_stats["source"] += 1

        filename = str(row_get(row, "filename", "original_name", "name", default=f"{orig_id}.png")).strip()
        raw_mime = str(row_get(row, "mime_type", "content_type", "mime", default="")).strip()
        created_at = normalize_iso_timestamp(row_get(row, "created_at", "created"), now_iso())

        blob_bytes = None
        for blob_col in ("data", "content", "blob"):
            val = row_get(row, blob_col)
            if isinstance(val, (bytes, bytearray, memoryview)):
                blob_bytes = bytes(val)
                break

        src_file = None if blob_bytes is not None else resolve_attachment_source_file(xiaozhan_dir, module, row)
        ext = detect_ext(raw_mime, filename, src_file)
        mime_type = detect_mime(raw_mime, ext)
        storage_relpath = f"{module}/{new_id}.{ext}"
        dest_file = attachments_dir / module / f"{new_id}.{ext}"

        sha256 = str(row_get(row, "sha256", default="")).strip()
        size_bytes = int(row_get(row, "size_bytes", "size", default=0) or 0)

        if blob_bytes is not None:
            size_bytes = len(blob_bytes)
            if not sha256:
                sha256 = hashlib.sha256(blob_bytes).hexdigest()
            if dest_file.is_file():
                att_stats["filesReused"] += 1
            else:
                if not dry_run:
                    dest_file.parent.mkdir(parents=True, exist_ok=True)
                    dest_file.write_bytes(blob_bytes)
                att_stats["filesCopied"] += 1
        elif src_file is not None:
            raw_bytes = src_file.read_bytes()
            size_bytes = len(raw_bytes)
            if not sha256:
                sha256 = hashlib.sha256(raw_bytes).hexdigest()
            if dest_file.is_file() and dest_file.stat().st_size == size_bytes:
                att_stats["filesReused"] += 1
            else:
                if not dry_run:
                    dest_file.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(src_file, dest_file)
                att_stats["filesCopied"] += 1
        else:
            att_stats["missingFiles"].append({"module": module, "origId": orig_id, "filename": filename})

        if new_id in existing_att_ids:
            att_stats["skipped"] += 1
            continue

        if not dry_run and target_conn is not None:
            target_conn.execute(
                """
                INSERT INTO personal_attachments (
                  id, module, filename, mime_type, size_bytes, sha256, storage_relpath, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO NOTHING
                """,
                (new_id, module, filename, mime_type, size_bytes, sha256, storage_relpath, created_at),
            )
        existing_att_ids.add(new_id)
        att_stats["inserted"] += 1

    return id_map


def rewrite_images_list(raw_images: Any, extra_att_ids: list[str], att_id_map: dict[str, str]) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    for item in parse_json_list(raw_images):
        ref_id = extract_attachment_ref_id(item)
        if ref_id and ref_id in att_id_map:
            url = f"/api/personal/attachments/{att_id_map[ref_id]}"
        elif isinstance(item, str) and item.strip():
            url = item.strip()
        elif isinstance(item, dict) and item.get("url"):
            url = str(item["url"]).strip()
        else:
            continue
        if url not in seen:
            seen.add(url)
            result.append(url)
    for orig_id in extra_att_ids:
        if orig_id in att_id_map:
            url = f"/api/personal/attachments/{att_id_map[orig_id]}"
            if url not in seen:
                seen.add(url)
                result.append(url)
    return result


def run_migration(
    *,
    xiaozhan_dir: Path,
    homenet_db: Path,
    attachments_dir: Path,
    username: str,
    dry_run: bool,
) -> dict[str, Any]:
    def resolve_db(sub: str, filename: str) -> Path:
        for cand in (
            xiaozhan_dir / filename,
            xiaozhan_dir / sub / filename,
            xiaozhan_dir / "data" / sub / filename,
            xiaozhan_dir / "data" / filename,
        ):
            if cand.is_file():
                return cand
        return xiaozhan_dir / filename

    auth_db = resolve_db("auth", "auth.sqlite")
    ledger_db = resolve_db("ledger", "ledger.sqlite")
    notes_db = resolve_db("notes", "notes.sqlite")

    source_user_id = locate_user_id(auth_db, username)

    stats: dict[str, Any] = {
        "notes": {"source": 0, "inserted": 0, "skipped": 0},
        "ledgerCategories": {"source": 0, "inserted": 0, "skipped": 0},
        "ledgerGroups": {"source": 0, "inserted": 0, "skipped": 0},
        "ledgerGroupPayments": {"source": 0, "inserted": 0, "skipped": 0},
        "ledgerEntries": {"source": 0, "inserted": 0, "skipped": 0, "byKind": {}},
        "attachments": {
            "source": 0,
            "inserted": 0,
            "skipped": 0,
            "filesCopied": 0,
            "filesReused": 0,
            "missingFiles": [],
        },
    }

    target_conn: sqlite3.Connection | None = None
    if dry_run:
        if homenet_db.is_file():
            target_conn = open_readonly_sqlite(homenet_db)
    else:
        homenet_db.parent.mkdir(parents=True, exist_ok=True)
        attachments_dir.mkdir(parents=True, exist_ok=True)
        target_conn = sqlite3.connect(str(homenet_db))
        target_conn.execute("PRAGMA journal_mode = WAL;")
        target_conn.execute("PRAGMA foreign_keys = ON;")
        target_conn.executescript(PERSONAL_SCHEMA_SQL)

    try:
        existing_notes = get_existing_ids(target_conn, "personal_notes")
        existing_cats = get_existing_ids(target_conn, "personal_ledger_categories")
        existing_groups = get_existing_ids(target_conn, "personal_ledger_groups")
        existing_gpay = get_existing_ids(target_conn, "personal_ledger_group_payments")
        existing_entries = get_existing_ids(target_conn, "personal_ledger_entries")
        existing_atts = get_existing_ids(target_conn, "personal_attachments")

        if not dry_run and target_conn is not None:
            target_conn.execute("BEGIN IMMEDIATE")

        # ==================== 1. Migrate ledger.sqlite ====================
        if ledger_db.is_file():
            lconn = open_readonly_sqlite(ledger_db)
            try:
                ltables = get_tables(lconn)

                # 1a. Categories
                cat_id_map: dict[str, str] = {}
                if "categories" in ltables:
                    rows = lconn.execute("SELECT * FROM categories").fetchall()
                    for row in rows:
                        if not matches_user(row, source_user_id) or is_deleted_row(row):
                            continue
                        orig_id = str(row["id"]).strip()
                        new_id = stable_id("cat", orig_id)
                        cat_id_map[orig_id] = new_id
                        stats["ledgerCategories"]["source"] += 1
                        if new_id in existing_cats:
                            stats["ledgerCategories"]["skipped"] += 1
                            continue
                        name = str(row_get(row, "name", default="未命名分类")).strip() or "未命名分类"
                        base_kind = normalize_kind(row_get(row, "base_kind", "kind", default="lend"))
                        created_at = normalize_iso_timestamp(row_get(row, "created_at", "created"), now_iso())
                        if not dry_run and target_conn is not None:
                            target_conn.execute(
                                """
                                INSERT INTO personal_ledger_categories (id, name, base_kind, created_at)
                                VALUES (?, ?, ?, ?)
                                ON CONFLICT(id) DO NOTHING
                                """,
                                (new_id, name, base_kind, created_at),
                            )
                        existing_cats.add(new_id)
                        stats["ledgerCategories"]["inserted"] += 1

                # 1b. Read active entries first so we know valid user entries
                valid_entry_rows: list[sqlite3.Row] = []
                entry_col_types: dict[str, str] = {}
                entry_id_map: dict[str, str] = {}
                if "entries" in ltables:
                    entry_col_types = get_columns(lconn, "entries")
                    for row in lconn.execute("SELECT * FROM entries").fetchall():
                        if not matches_user(row, source_user_id) or is_deleted_row(row):
                            continue
                        orig_id = str(row["id"]).strip()
                        entry_id_map[orig_id] = stable_id("led", orig_id)
                        valid_entry_rows.append(row)

                # 1c. Read ledger_groups & group_members
                group_id_map: dict[str, str] = {}
                group_person_map: dict[str, str] = {}
                members_by_group: dict[str, list[str]] = {}
                group_by_entry: dict[str, str] = {}
                if "group_members" in ltables:
                    gm_rows = lconn.execute("SELECT * FROM group_members").fetchall()
                    for gm in gm_rows:
                        if is_deleted_row(gm):
                            continue
                        gid_raw = str(row_get(gm, "group_id", default="")).strip()
                        eid_raw = str(row_get(gm, "entry_id", "ledger_entry_id", "member_id", default="")).strip()
                        if not gid_raw or not eid_raw or eid_raw not in entry_id_map:
                            continue
                        members_by_group.setdefault(gid_raw, []).append(eid_raw)
                        group_by_entry[eid_raw] = gid_raw

                if "ledger_groups" in ltables:
                    for row in lconn.execute("SELECT * FROM ledger_groups").fetchall():
                        if not matches_user(row, source_user_id) or is_deleted_row(row):
                            continue
                        orig_gid = str(row["id"]).strip()
                        new_gid = stable_id("grp", orig_gid)
                        group_id_map[orig_gid] = new_gid
                        person = str(row_get(row, "person", "contact", "counterparty", default="")).strip()
                        group_person_map[orig_gid] = person
                        stats["ledgerGroups"]["source"] += 1

                        # Merge members from group_members table + member_ids_json column if present
                        orig_members = list(members_by_group.get(orig_gid, []))
                        for raw_mid in parse_json_list(row_get(row, "member_ids_json", "member_ids")):
                            mid_s = str(raw_mid).strip()
                            if mid_s in entry_id_map and mid_s not in orig_members:
                                orig_members.append(mid_s)
                                group_by_entry.setdefault(mid_s, orig_gid)

                        mapped_members = []
                        for om in orig_members:
                            mapped_id = entry_id_map.get(om)
                            if mapped_id and mapped_id not in mapped_members:
                                mapped_members.append(mapped_id)

                        if new_gid in existing_groups:
                            stats["ledgerGroups"]["skipped"] += 1
                            continue

                        name = str(row_get(row, "name", default="未命名分组")).strip() or "未命名分组"
                        note = str(row_get(row, "note", "memo", default="")).strip()
                        created_at = normalize_iso_timestamp(row_get(row, "created_at", "created"), now_iso())
                        updated_at = normalize_iso_timestamp(row_get(row, "updated_at", "updated"), created_at)

                        if not dry_run and target_conn is not None:
                            target_conn.execute(
                                """
                                INSERT INTO personal_ledger_groups (
                                  id, person, name, note, member_ids_json, created_at, updated_at, deleted_at
                                ) VALUES (?, ?, ?, ?, ?, ?, ?, '')
                                ON CONFLICT(id) DO NOTHING
                                """,
                                (new_gid, person, name, note, json.dumps(mapped_members, ensure_ascii=False), created_at, updated_at),
                            )
                        existing_groups.add(new_gid)
                        stats["ledgerGroups"]["inserted"] += 1

                # Pre-index linked entry metadata for group_payments (legacy xiaozhan stores date/channel/person on child entries)
                gp_entry_meta: dict[str, dict[str, str]] = {}
                for erow in valid_entry_rows:
                    gp_id_raw = str(row_get(erow, "group_payment_id", default="")).strip()
                    if gp_id_raw and gp_id_raw not in gp_entry_meta:
                        gp_entry_meta[gp_id_raw] = {
                            "person": str(row_get(erow, "person", "contact", "counterparty", default="")).strip(),
                            "date": str(row_get(erow, "date", "entry_date", default="") or "").strip()[:10],
                            "channel": str(row_get(erow, "channel", default="") or "").strip(),
                            "note": str(row_get(erow, "note", "memo", "remark", default="") or "").strip(),
                        }

                # 1d. Group payments
                gpay_id_map: dict[str, str] = {}
                gpay_group_map: dict[str, str] = {}
                if "group_payments" in ltables:
                    gp_col_types = get_columns(lconn, "group_payments")
                    for row in lconn.execute("SELECT * FROM group_payments").fetchall():
                        orig_gid = str(row_get(row, "group_id", default="")).strip()
                        if "user_id" in row.keys():
                            if not matches_user(row, source_user_id):
                                continue
                        elif orig_gid not in group_id_map:
                            continue
                        if is_deleted_row(row):
                            continue
                        orig_pid = str(row["id"]).strip()
                        new_pid = stable_id("gpay", orig_pid)
                        gpay_id_map[orig_pid] = new_pid
                        if orig_gid:
                            gpay_group_map[orig_pid] = orig_gid
                        stats["ledgerGroupPayments"]["source"] += 1
                        if new_pid in existing_gpay:
                            stats["ledgerGroupPayments"]["skipped"] += 1
                            continue

                        new_gid = group_id_map.get(orig_gid, stable_id("grp", orig_gid) if orig_gid else "")
                        meta = gp_entry_meta.get(orig_pid, {})
                        created_at = normalize_iso_timestamp(row_get(row, "created_at", "created"), now_iso())
                        person = (
                            str(row_get(row, "person", "contact", default="")).strip()
                            or group_person_map.get(orig_gid, "")
                            or meta.get("person", "")
                        )
                        amount = parse_amount_cents(row, gp_col_types)
                        raw_date = row_get(row, "date", "occurred_at")
                        date_str = (
                            normalize_iso_timestamp(raw_date, "")[:10]
                            if isinstance(raw_date, (int, float))
                            else str(raw_date or "").strip()[:10]
                        )
                        if not date_str:
                            date_str = meta.get("date") or created_at[:10]
                        channel = str(row_get(row, "channel", default="")).strip() or meta.get("channel") or "其他"
                        note = str(row_get(row, "note", "memo", default="")).strip() or meta.get("note", "")
                        revoked_at = normalize_iso_timestamp(row_get(row, "revoked_at"), "")

                        if not dry_run and target_conn is not None:
                            target_conn.execute(
                                """
                                INSERT INTO personal_ledger_group_payments (
                                  id, group_id, person, amount, date, channel, note, created_at, revoked_at
                                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                                ON CONFLICT(id) DO NOTHING
                                """,
                                (new_pid, new_gid, person, amount, date_str, channel, note, created_at, revoked_at),
                            )
                        existing_gpay.add(new_pid)
                        stats["ledgerGroupPayments"]["inserted"] += 1

                # 1e. Ledger attachments referenced by valid entries
                ledger_att_rows_by_id: dict[str, sqlite3.Row] = {}
                ledger_atts_by_entry: dict[str, list[str]] = {}
                referenced_ledger_att_ids: set[str] = set()

                if "attachments" in ltables:
                    for arow in lconn.execute("SELECT * FROM attachments").fetchall():
                        if is_deleted_row(arow):
                            continue
                        if "user_id" in arow.keys() and not matches_user(arow, source_user_id):
                            continue
                        aid = str(arow["id"]).strip()
                        ledger_att_rows_by_id[aid] = arow
                        fk_eid = str(row_get(arow, "entry_id", "ledger_entry_id", default="")).strip()
                        if fk_eid and fk_eid in entry_id_map:
                            ledger_atts_by_entry.setdefault(fk_eid, []).append(aid)
                            referenced_ledger_att_ids.add(aid)

                for erow in valid_entry_rows:
                    for item in parse_json_list(row_get(erow, "images_json", "images", "attachments_json")):
                        ref_id = extract_attachment_ref_id(item)
                        if ref_id and ref_id in ledger_att_rows_by_id:
                            referenced_ledger_att_ids.add(ref_id)

                ledger_att_map = migrate_attachment_rows(
                    module="ledger",
                    prefix="att_ledger",
                    referenced_ids=referenced_ledger_att_ids,
                    att_rows_by_id=ledger_att_rows_by_id,
                    xiaozhan_dir=xiaozhan_dir,
                    attachments_dir=attachments_dir,
                    existing_att_ids=existing_atts,
                    target_conn=target_conn,
                    dry_run=dry_run,
                    att_stats=stats["attachments"],
                )

                # 1f. Insert entries
                for row in valid_entry_rows:
                    orig_id = str(row["id"]).strip()
                    new_id = entry_id_map[orig_id]
                    kind = normalize_kind(row_get(row, "kind", "type", default="lend"))
                    stats["ledgerEntries"]["source"] += 1
                    stats["ledgerEntries"]["byKind"][kind] = stats["ledgerEntries"]["byKind"].get(kind, 0) + 1
                    if new_id in existing_entries:
                        stats["ledgerEntries"]["skipped"] += 1
                        continue

                    person = str(row_get(row, "person", "contact", "counterparty", default="")).strip()
                    amount = parse_amount_cents(row, entry_col_types)
                    created_at = normalize_iso_timestamp(row_get(row, "created_at", "created"), now_iso())
                    updated_at = normalize_iso_timestamp(row_get(row, "updated_at", "updated"), created_at)
                    date_raw = row_get(row, "date", "entry_date", "occurred_at", default="")
                    date_str = (
                        normalize_iso_timestamp(date_raw, "")[:10]
                        if isinstance(date_raw, (int, float))
                        else (str(date_raw).strip()[:10] if date_raw is not None else "")
                    )
                    if not date_str and kind not in ("gift_out", "gift_in"):
                        date_str = created_at[:10]
                    channel = str(row_get(row, "channel", default="其他")).strip() or "其他"
                    note = str(row_get(row, "note", "memo", "remark", default="")).strip()

                    orig_parent = str(row_get(row, "parent_id", "parent", default="")).strip()
                    new_parent = entry_id_map.get(orig_parent, "") if orig_parent else ""

                    orig_cat = str(row_get(row, "category_id", default="")).strip()
                    new_cat = cat_id_map.get(orig_cat, "") if orig_cat else ""

                    orig_gp = str(row_get(row, "group_payment_id", default="")).strip()
                    new_gp = gpay_id_map.get(orig_gp, "") if orig_gp else ""

                    orig_grp = (
                        str(row_get(row, "group_id", default="")).strip()
                        or group_by_entry.get(orig_id, "")
                        or (gpay_group_map.get(orig_gp, "") if orig_gp else "")
                    )
                    new_grp = group_id_map.get(orig_grp, "") if orig_grp else ""

                    images = rewrite_images_list(
                        row_get(row, "images_json", "images", "attachments_json"),
                        ledger_atts_by_entry.get(orig_id, []),
                        ledger_att_map,
                    )

                    if not dry_run and target_conn is not None:
                        target_conn.execute(
                            """
                            INSERT INTO personal_ledger_entries (
                              id, person, kind, amount, date, channel, note, images_json,
                              parent_id, category_id, group_id, group_payment_id,
                              created_at, updated_at, deleted_at
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')
                            ON CONFLICT(id) DO NOTHING
                            """,
                            (
                                new_id,
                                person,
                                kind,
                                amount,
                                date_str,
                                channel,
                                note,
                                json.dumps(images, ensure_ascii=False),
                                new_parent,
                                new_cat,
                                new_grp,
                                new_gp,
                                created_at,
                                updated_at,
                            ),
                        )
                    existing_entries.add(new_id)
                    stats["ledgerEntries"]["inserted"] += 1
            finally:
                lconn.close()

        # ==================== 2. Migrate notes.sqlite ====================
        if notes_db.is_file():
            nconn = open_readonly_sqlite(notes_db)
            try:
                ntables = get_tables(nconn)
                valid_note_rows: list[sqlite3.Row] = []
                note_id_map: dict[str, str] = {}
                if "notes" in ntables:
                    for row in nconn.execute("SELECT * FROM notes").fetchall():
                        if not matches_user(row, source_user_id) or is_deleted_row(row):
                            continue
                        orig_id = str(row["id"]).strip()
                        note_id_map[orig_id] = stable_id("note", orig_id)
                        valid_note_rows.append(row)

                note_att_rows_by_id: dict[str, sqlite3.Row] = {}
                note_atts_by_note: dict[str, list[str]] = {}
                referenced_note_att_ids: set[str] = set()

                if "attachments" in ntables:
                    for arow in nconn.execute("SELECT * FROM attachments").fetchall():
                        if is_deleted_row(arow):
                            continue
                        if "user_id" in arow.keys() and not matches_user(arow, source_user_id):
                            continue
                        aid = str(arow["id"]).strip()
                        note_att_rows_by_id[aid] = arow
                        fk_nid = str(row_get(arow, "note_id", default="")).strip()
                        if fk_nid and fk_nid in note_id_map:
                            note_atts_by_note.setdefault(fk_nid, []).append(aid)
                            referenced_note_att_ids.add(aid)

                for nrow in valid_note_rows:
                    for item in parse_json_list(row_get(nrow, "images_json", "images", "attachments_json")):
                        ref_id = extract_attachment_ref_id(item)
                        if ref_id and ref_id in note_att_rows_by_id:
                            referenced_note_att_ids.add(ref_id)

                note_att_map = migrate_attachment_rows(
                    module="notes",
                    prefix="att_note",
                    referenced_ids=referenced_note_att_ids,
                    att_rows_by_id=note_att_rows_by_id,
                    xiaozhan_dir=xiaozhan_dir,
                    attachments_dir=attachments_dir,
                    existing_att_ids=existing_atts,
                    target_conn=target_conn,
                    dry_run=dry_run,
                    att_stats=stats["attachments"],
                )

                for row in valid_note_rows:
                    orig_id = str(row["id"]).strip()
                    new_id = note_id_map[orig_id]
                    stats["notes"]["source"] += 1
                    if new_id in existing_notes:
                        stats["notes"]["skipped"] += 1
                        continue

                    title = str(row_get(row, "title", default="")).strip()
                    body = str(row_get(row, "body", "content", default=""))
                    created_at = normalize_iso_timestamp(row_get(row, "created_at", "created"), now_iso())
                    updated_at = normalize_iso_timestamp(row_get(row, "updated_at", "updated"), created_at)
                    occurred_at = normalize_iso_timestamp(row_get(row, "occurred_at", "date"), created_at)
                    location = str(row_get(row, "location", default="")).strip()

                    archived_at = normalize_iso_timestamp(row_get(row, "archived_at", "archived"), "")
                    if not archived_at and "is_archived" in row.keys() and row["is_archived"]:
                        archived_at = updated_at

                    images = rewrite_images_list(
                        row_get(row, "images_json", "images", "attachments_json"),
                        note_atts_by_note.get(orig_id, []),
                        note_att_map,
                    )

                    if not dry_run and target_conn is not None:
                        target_conn.execute(
                            """
                            INSERT INTO personal_notes (
                              id, title, body, occurred_at, location, images_json,
                              archived_at, created_at, updated_at, deleted_at
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '')
                            ON CONFLICT(id) DO NOTHING
                            """,
                            (
                                new_id,
                                title,
                                body,
                                occurred_at,
                                location,
                                json.dumps(images, ensure_ascii=False),
                                archived_at,
                                created_at,
                                updated_at,
                            ),
                        )
                    existing_notes.add(new_id)
                    stats["notes"]["inserted"] += 1
            finally:
                nconn.close()

        if not dry_run and target_conn is not None:
            target_conn.commit()
    except Exception:
        if not dry_run and target_conn is not None:
            try:
                target_conn.rollback()
            except Exception:
                pass
        raise
    finally:
        if target_conn is not None:
            target_conn.close()

    return {
        "ok": True,
        "dryRun": dry_run,
        "username": username,
        "sourceUserId": source_user_id,
        "xiaozhanDir": str(xiaozhan_dir),
        "homenetDb": str(homenet_db),
        "attachmentsDir": str(attachments_dir),
        "stats": stats,
    }


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Idempotently migrate Xiaozhan (栖序) notes & ledger data to HomeNet Hub SQLite."
    )
    parser.add_argument("--xiaozhan-dir", required=True, help="Directory containing auth.sqlite, ledger.sqlite, notes.sqlite")
    parser.add_argument("--homenet-db", required=True, help="Target HomeNet Hub homenet-hub.sqlite path")
    parser.add_argument(
        "--attachments-dir",
        default="",
        help="Target personal-attachments directory (default: <dirname(homenet-db)>/personal-attachments)",
    )
    parser.add_argument("--username", default="admin", help="Username in auth.sqlite to migrate (default: admin)")
    parser.add_argument("--dry-run", action="store_true", help="Inspect and report migration stats without modifying target DB or files")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv if argv is not None else sys.argv[1:])
    xiaozhan_dir = Path(args.xiaozhan_dir).resolve()
    homenet_db = Path(args.homenet_db).resolve()
    attachments_dir = (
        Path(args.attachments_dir).resolve()
        if args.attachments_dir
        else homenet_db.parent / "personal-attachments"
    )
    report = run_migration(
        xiaozhan_dir=xiaozhan_dir,
        homenet_db=homenet_db,
        attachments_dir=attachments_dir,
        username=args.username,
        dry_run=bool(args.dry_run),
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
