"""Gerbang instrumen STEP 0 — produksi/uji tidak mulai tagihan sebelum channel siap."""

import pytest
from unittest.mock import MagicMock, patch

from src.exceptions import ConfigError, ErrorClass
from src.orchestrator.readiness import (
    gerbang_instrument_sebelum_produksi,
    readiness_untuk_run,
    validasi_kunci_akun_produksi,
    _VALIDATE_CACHE,
)


class TestReadinessUjiTanpaTerbit:
    def test_hanya_youtube_telegram_kurang_lolos_uji(self):
        sb = MagicMock()
        with patch("src.orchestrator.readiness.channel_readiness") as cr:
            cr.return_value = {
                "ready": False,
                "missing": ["koneksi YouTube", "Telegram"],
                "check_failed": False,
                "reasons": [],
            }
            rd = readiness_untuk_run(sb, {"id": "x"}, run_kind="test")
        assert rd["ready"] is True
        assert rd["missing"] == []

    def test_model_visual_kurang_tetap_gagal_uji(self):
        sb = MagicMock()
        with patch("src.orchestrator.readiness.channel_readiness") as cr:
            cr.return_value = {
                "ready": False,
                "missing": ["model visual", "koneksi YouTube"],
                "check_failed": False,
                "reasons": [{"slot": "gambar", "model": "gpt-old", "code": "model_inactive"}],
            }
            rd = readiness_untuk_run(sb, {"id": "x"}, run_kind="test")
        assert rd["ready"] is False
        assert "model visual" in rd["missing"]


class TestGerbangInstrument:
    def test_channel_tidak_siap_config_error(self):
        sb = MagicMock()
        ch = {"id": "c1", "tenant_id": "t1"}
        with patch("src.orchestrator.readiness.readiness_untuk_run") as ru:
            ru.return_value = {
                "ready": False,
                "missing": ["model visual"],
                "check_failed": False,
                "reasons": [],
            }
            with pytest.raises(ConfigError) as ei:
                gerbang_instrument_sebelum_produksi(sb, ch, tenant_config=None, run_kind="")
        assert "belum siap" in str(ei.value).lower()

    def test_cek_db_transient(self):
        sb = MagicMock()
        ch = {"id": "c1", "tenant_id": "t1"}
        with patch("src.orchestrator.readiness.readiness_untuk_run") as ru:
            ru.return_value = {"ready": False, "missing": [], "check_failed": True, "reasons": []}
            with pytest.raises(ConfigError) as ei:
                gerbang_instrument_sebelum_produksi(sb, ch, tenant_config=None, run_kind="")
        assert ei.value.error_class is ErrorClass.TRANSIENT
        assert ei.value.milik_kita is True

    def test_kunci_invalid_ditolak(self):
        _VALIDATE_CACHE.clear()
        sb = MagicMock()
        ch = {
            "id": "c1",
            "tenant_id": "t1",
            "llm_account_id": "a1",
            "tts_account_id": None,
            "visual_account_id": None,
        }
        with patch("src.orchestrator.readiness.readiness_untuk_run") as ru:
            ru.return_value = {"ready": True, "missing": [], "check_failed": False, "reasons": []}
            with patch("src.orchestrator.readiness.validasi_kunci_akun_produksi") as vk:
                vk.return_value = ["kunci OpenAI ditolak penyedia"]
                with pytest.raises(ConfigError):
                    gerbang_instrument_sebelum_produksi(sb, ch, tenant_config=None, run_kind="test")


class TestValidateCache:
    def test_cache_hindari_panggilan_ulang(self):
        _VALIDATE_CACHE.clear()
        with patch("src.utils.api_key_vault.list_ai_accounts") as la:
            la.return_value = [
                {"id": "a1", "provider_key": "openai", "key": "sk-test", "label": "x"}
            ]
            with patch("src.utils.api_key_vault.validate_ai_key", return_value="valid") as va:
                validasi_kunci_akun_produksi("t1", ["a1"])
                validasi_kunci_akun_produksi("t1", ["a1"])
        assert va.call_count == 1


class TestPipelineMemanggilGerbang:
    def test_pipeline_run_memuat_gerbang_step_0b(self):
        import pathlib
        src = pathlib.Path("src/orchestrator/pipeline.py").read_text()
        assert "gerbang_instrument_sebelum_produksi" in src
        assert "STEP 0b" in src
        idx0b = src.index("STEP 0b")
        idx1 = src.index("STEP 1/7")
        assert idx0b < idx1
