"""
Gerbang aktivasi channel (F1-08 / kredensial per-channel 2026-06-24).

Channel READY (boleh diaktifkan + diproduksi) bila SEMUA lengkap & valid PER-CHANNEL:
  niche · penyedia+model+kunci tiap elemen (LLM/TTS/Visual, provider-aware) · voice · YouTube OAuth.

SUMBER KEBENARAN TUNGGAL = fungsi DB `channel_missing(channels)` (via RPC `channel_missing_by_id`).
Worker, RPC FE, dan trigger DB pakai LOGIKA YANG SAMA PERSIS → akar bug "BE vs DB beda lapasan" hilang.

NO-FALLBACK (§3.8): channel tak lengkap → tak produksi (bukan produksi pakai default diam-diam).
Dipakai producer (skip channel non-ready) — FAIL-OPEN saat cek ERROR transient (lindungi channel sehat).
"""

from __future__ import annotations

import os
import time
from typing import TYPE_CHECKING

from loguru import logger

if TYPE_CHECKING:
    from src.intelligence.config import TenantConfig

# Uji produksi / niche tanpa terbit: tidak perlu YouTube/Telegram (selaras testChannelReadiness FE).
_MISSING_LEPAS_UJI_TANPA_TERBIT = frozenset({"koneksi YouTube", "Telegram"})

_VALIDATE_CACHE: dict[str, tuple[float, str]] = {}
_VALIDATE_TTL_SEC = max(60, int(os.getenv("VALIDATE_AI_KEY_CACHE_TTL_SEC", "1800")))


def channel_readiness(sb, ch: dict) -> dict:
    """Return {ready: bool, missing: [str], check_failed: bool, reasons: [dict]}.
    check_failed=True → cek tak tuntas (error transient) → producer FAIL-OPEN (jangan skip channel sehat).
    `reasons` = alasan BERSTRUKTUR (migr 0204) untuk keadaan yang bisa diukur pasti."""
    cid = str(ch.get("id") or ch.get("channel_id") or "")
    if not cid:
        return {"ready": False, "missing": ["akses/channel"], "check_failed": True, "reasons": []}
    try:
        r = sb.rpc("channel_missing_by_id", {"p_channel_id": cid}).execute()
        missing = list(r.data or [])
        reasons: list = []
        if missing:
            try:
                b = sb.rpc("channel_blockers_by_id", {"p_channel_id": cid}).execute()
                reasons = list(b.data or [])
            except Exception as e:
                logger.warning(f"[Readiness] alasan channel {cid} tak terbaca (non-fatal): {e}")
        return {"ready": len(missing) == 0, "missing": missing, "check_failed": False,
                "reasons": reasons}
    except Exception as e:
        logger.warning(f"[Readiness] cek channel {cid} gagal: {e}")
        return {"ready": False, "missing": [], "check_failed": True, "reasons": []}


def readiness_untuk_run(sb, ch: dict, *, run_kind: str) -> dict:
    """Sama channel_readiness; uji tanpa terbit boleh lolos jika hanya kurang YouTube/Telegram."""
    rd = channel_readiness(sb, ch)
    if rd.get("check_failed"):
        return rd
    if run_kind in ("test", "admin_test", "test_nopub") and not rd["ready"]:
        missing = [m for m in rd["missing"] if m not in _MISSING_LEPAS_UJI_TANPA_TERBIT]
        if not missing:
            return {**rd, "ready": True, "missing": []}
        return {**rd, "missing": missing, "ready": False}
    return rd


def _format_alasan(reasons: list) -> str:
    if not reasons:
        return ""
    parts = []
    for r in reasons:
        slot = r.get("slot") or "?"
        model = r.get("model") or ""
        code = r.get("code") or ""
        prov = r.get("provider_name") or r.get("provider") or ""
        tail = " ".join(x for x in (model, prov, code) if x)
        parts.append(f"{slot}: {tail}".strip(": "))
    return "; ".join(parts)


def validasi_kunci_akun_produksi(tenant_id: str, account_ids: list[str]) -> list[str]:
    """validate-early ke vendor (cache TTL). Kosong = OK."""
    from src.utils.api_key_vault import list_ai_accounts, validate_ai_key

    if not tenant_id:
        return ["tenant tidak dikenali"]
    ids = [str(a) for a in account_ids if a]
    if not ids:
        return []

    try:
        pool = {str(a["id"]): a for a in list_ai_accounts(tenant_id) if a.get("id")}
    except Exception as e:
        logger.warning(f"[Readiness] pool kunci tenant={tenant_id} gagal dibaca: {e}")
        return []

    masalah: list[str] = []
    now = time.time()
    for aid in ids:
        acc = pool.get(aid)
        if not acc:
            masalah.append(f"kunci AI terpilih tidak ada di pool ({aid[:8]}…)")
            continue
        pk = (acc.get("provider_key") or "").strip()
        key = (acc.get("key") or "").strip()
        if not pk or not key:
            continue
        cache_key = f"{tenant_id}:{aid}"
        cached = _VALIDATE_CACHE.get(cache_key)
        if cached and cached[0] > now:
            status = cached[1]
        else:
            status = validate_ai_key(pk, key)
            _VALIDATE_CACHE[cache_key] = (now + _VALIDATE_TTL_SEC, status)
        if status == "valid":
            continue
        label = (acc.get("label") or pk or aid)[:40]
        if status == "invalid":
            masalah.append(f"kunci {label} ditolak penyedia — periksa di Pengaturan kunci AI")
        elif status != "unchecked":
            masalah.append(f"kunci {label}: status {status}")
    return masalah


def muat_baris_channel(sb, channel_id: str) -> dict | None:
    if not channel_id:
        return None
    try:
        r = sb.table("channels").select("*").eq("id", channel_id).single().execute()
        return r.data
    except Exception as e:
        logger.warning(f"[Readiness] muat channel {channel_id} gagal: {e}")
        return None


def gerbang_instrument_sebelum_produksi(
    sb,
    ch: dict,
    *,
    tenant_config: "TenantConfig | None",
    run_kind: str,
) -> None:
    """STEP 0b — setelah string kredensial & preset; sebelum tren/naskah (satu pintu semua jalur)."""
    from src.exceptions import ConfigError, ErrorClass

    if not ch or not ch.get("id"):
        return

    rd = readiness_untuk_run(sb, ch, run_kind=run_kind or "")
    if rd.get("check_failed"):
        raise ConfigError(
            "Pemeriksaan kesiapan channel gagal sesaat",
            step="validation",
            error_class=ErrorClass.TRANSIENT,
            milik_kita=True,
            human_message=("Pemeriksaan kesiapan channel gagal sesaat — sistem akan otomatis "
                           "mencoba kembali. Tidak ada yang perlu Anda ubah."),
        )

    if not rd["ready"]:
        missing = rd.get("missing") or []
        alasan = _format_alasan(rd.get("reasons") or [])
        teks = "Channel belum siap untuk produksi: " + ", ".join(missing)
        if alasan:
            teks += f" ({alasan})"
        raise ConfigError(teks, step="validation", milik_kita=False, human_message=teks)

    tenant_id = str(ch.get("tenant_id") or getattr(tenant_config, "tenant_id", "") or "")
    akun_ids = [
        ch.get("llm_account_id"),
        ch.get("tts_account_id"),
        ch.get("visual_account_id"),
    ]
    kunci_masalah = validasi_kunci_akun_produksi(tenant_id, akun_ids)
    if kunci_masalah:
        teks = "; ".join(kunci_masalah)
        raise ConfigError(teks, step="validation", human_message=teks)
