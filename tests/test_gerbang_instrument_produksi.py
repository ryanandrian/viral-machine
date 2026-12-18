"""Gerbang instrumen STEP 0 — DB saja; produksi otomatis ditolak saat channel dijeda."""

import pytest
from unittest.mock import MagicMock, patch

from src.exceptions import ConfigError, ErrorClass
from src.orchestrator.readiness import (
    gerbang_instrument_sebelum_produksi,
    readiness_untuk_run,
    _tolak_jika_dijeda_otomatis,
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


class TestDijedaOtomatis:
    def test_produksi_terjadwal_ditolak_saat_paused(self):
        ch = {"id": "c1", "production_paused": True, "production_paused_class": "quota_exhausted"}
        with pytest.raises(ConfigError) as ei:
            _tolak_jika_dijeda_otomatis(ch, "")
        assert ei.value.error_class is ErrorClass.QUOTA_EXHAUSTED
        assert "kredit" in (ei.value.human_message or "").lower()

    def test_uji_pulihkan_boleh_saat_paused(self):
        ch = {"id": "c1", "production_paused": True, "production_paused_class": "quota_exhausted"}
        _tolak_jika_dijeda_otomatis(ch, "test")

    def test_gerbang_gabung_uji_pulihkan_tidak_raise_pause(self):
        sb = MagicMock()
        ch = {
            "id": "c1",
            "tenant_id": "t1",
            "production_paused": True,
            "production_paused_class": "quota_exhausted",
        }
        with patch("src.orchestrator.readiness.readiness_untuk_run") as ru:
            ru.return_value = {"ready": True, "missing": [], "check_failed": False, "reasons": []}
            gerbang_instrument_sebelum_produksi(sb, ch, tenant_config=None, run_kind="test")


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


class TestPipelineMemanggilGerbang:
    def test_pipeline_run_memuat_gerbang_step_0b(self):
        import pathlib
        src = pathlib.Path("src/orchestrator/pipeline.py").read_text()
        assert "gerbang_instrument_sebelum_produksi" in src
        assert "STEP 0b" in src
        idx0b = src.index("STEP 0b")
        idx1 = src.index("STEP 1/7")
        assert idx0b < idx1
        assert "validate_ai_key" not in src[src.index("STEP 0b"):src.index("STEP 1/7")]
