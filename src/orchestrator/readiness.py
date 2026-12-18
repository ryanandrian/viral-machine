"""
Gerbang aktivasi channel (F1-08 / kredensial per-channel 2026-06-24).

Channel READY (boleh diaktifkan + diproduksi) bila SEMUA lengkap & valid PER-CHANNEL:
  niche · penyedia+model+kunci tiap elemen (LLM/TTS/Visual, provider-aware) · voice · YouTube OAuth.

SUMBER KEBENARAN TUNGGAL = fungsi DB `channel_missing(channels)` (via RPC `channel_missing_by_id`).
Worker, RPC FE, dan trigger DB pakai LOGIKA YANG SAMA PERSIS → akar bug "BE vs DB beda lapasan" hilang.

NO-FALLBACK (§3.8): channel tak lengkap → tak produksi (bukan produksi pakai default diam-diam).
Dipakai producer (skip channel non-ready) — FAIL-OPEN saat cek ERROR transient (lindungi channel sehat).

STEP 0b (2026-12-18): hanya DB — tanpa validate_ai_key tiap run (hemat waktu; cek kunci = saat simpan
di panel). Produksi otomatis (bukan uji pulihkan) ditolak bila `production_paused`.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from loguru import logger

if TYPE_CHECKING:
    from src.intelligence.config import TenantConfig

# Uji produksi / niche tanpa terbit: tidak perlu YouTube/Telegram (selaras testChannelReadiness FE).
_MISSING_LEPAS_UJI_TANPA_TERBIT = frozenset({"koneksi YouTube", "Telegram"})

# Jalur tenant sengaja menjalankan uji untuk pulihkan (tombol "Jalankan uji & pulihkan") — boleh walau paused.
_RUN_KIND_UJI_PULIHKAN = frozenset({"test", "admin_test", "test_nopub", "retry"})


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
    if run_kind in _RUN_KIND_UJI_PULIHKAN and not rd["ready"]:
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


def _tolak_jika_dijeda_otomatis(ch: dict, run_kind: str) -> None:
    """Produksi terjadwal/stok tidak boleh jalan saat circuit-breaker — hanya DB, tanpa panggilan vendor."""
    from src.exceptions import ConfigError, ErrorClass

    if not ch.get("production_paused"):
        return
    rk = (run_kind or "").strip()
    if rk in _RUN_KIND_UJI_PULIHKAN:
        return
    kelas = (ch.get("production_paused_class") or "").strip()
    if kelas == ErrorClass.QUOTA_EXHAUSTED.value:
        ec = ErrorClass.QUOTA_EXHAUSTED
        human = (
            "Kuota/kredit penyedia AI sudah habis. Isi saldo di akun penyedia Anda, "
            "lalu gunakan Jalankan uji & pulihkan."
        )
    else:
        ec = None
        human = (ch.get("production_paused_reason") or "").strip()
        if not human:
            human = (
                "Produksi channel dihentikan otomatis — perbaiki penyebabnya "
                "lalu jalankan uji pulihkan."
            )
        elif len(human) > 400:
            human = human[:397] + "…"
    raise ConfigError(
        human,
        step="validation",
        error_class=ec,
        human_message=human,
        milik_kita=False,
    )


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
    """STEP 0b — DB saja: rem produksi + readiness; sebelum tren/naskah (satu pintu semua jalur)."""
    from src.exceptions import ConfigError, ErrorClass

    if not ch or not ch.get("id"):
        return

    _tolak_jika_dijeda_otomatis(ch, run_kind or "")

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
