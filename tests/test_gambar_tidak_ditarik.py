"""GAMBAR TIDAK BOLEH DITARIK MASUK BINGKAI — proporsi itu isi gambar, bukan hiasan.

CACAT YANG DIJAGA (terukur 2026-12-13, dilaporkan owner: *"bukan dipaksakan memotong gambar yang
bisa merusak penampakan"*).

Rantai yang benar: model gambar menghasilkan gambar pada RASIO TERTENTU, lalu ffmpeg menyiapkannya
jadi bingkai 9:16 (Shorts). Yang dipakai produksi sampai hari ini:

    scale=8000:-1            ← memperbesar sampai LEBAR 8000, tingginya mengikuti proporsi
    zoompan ... s=1080x1920  ← zoompan MEREKATKAN gambar ke 1080x1920, bukan memotongnya

Untuk gambar yang rasionya BUKAN 9:16, `zoompan` memaksa rasio lain masuk bingkai dengan cara
MENGUBAH SKALA TIAP ARAH. Diukur dengan gambar uji 1024x1536 berisi kotak 300x300:
kotaknya keluar **316x374** — bukan persegi lagi. Artinya seluruh gambar ditarik ~18% ke atas:
wajah, badan, dan bangunan tampak kurus-memanjang.

Kenapa ini menyentuh SEMUA channel gambar, bukan satu model:
  • `gpt-image-*`  → 1024x1536 (2:3)  ⇒ ditarik
  • `cf-flux-schnell` → persegi (dokumen resmi Cloudflare: ukuran TIDAK bisa diatur) ⇒ ditarik lebih
  • `flux-*` (fal)  → 1080x1920 (9:16) ⇒ kebetulan sudah benar
  • `gemini-*`      → 9:16             ⇒ kebetulan sudah benar
Jadi yang salah bukan vendor, melainkan SATU baris penyiapan gambar di mesin kita.

YANG DIJAGA DI SINI — PERILAKU, bukan teks harfiah filter:
  1. kotak persegi HARUS keluar persegi (proporsi tak berubah) — diukur dari piksel hasil render;
  2. gambar yang SUDAH 9:16 tidak boleh berubah sama sekali (model yang sudah benar = nol regresi);
  3. ketiga arah gerak (zoom · pan · still) sama-sama tunduk pada aturan ini.

Uji 1–3 menjalankan ffmpeg SUNGGUHAN pada gambar sintetis kecil (nol jaringan, nol kredit, ±2 dtk).
"""
import os
import shutil
import subprocess
import sys
import tempfile

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from src.providers.visual.ai_image import AIImageProvider  # noqa: E402

FFMPEG = shutil.which("ffmpeg")
pytestmark = pytest.mark.skipif(FFMPEG is None, reason="ffmpeg tak terpasang di mesin ini")


# ── Alat ukur: render gambar sintetis → jalankan filter produksi → ukur hasilnya ──────────────

BIRU, MERAH = (0, 0, 255), (255, 0, 0)


def _gambar_uji(tmp: str, lebar: int, tinggi: int, nama: str = "masuk.png") -> str:
    """Gambar uji: kotak BIRU persegi di tengah, latar MERAH. Kotak inilah yang diukur.

    Kotak dibuat pada ukuran yang sama di kedua sumbu (persegi) supaya setiap perubahan bentuk
    pada hasil = bukti gambar ditarik/dipotong, bukan bukti ketelitian pengukuran.
    """
    sisi = min(lebar, tinggi) // 3
    x = (lebar - sisi) // 2
    y = (tinggi - sisi) // 2
    keluar = os.path.join(tmp, nama)
    subprocess.run(
        [FFMPEG, "-v", "error", "-f", "lavfi", "-i", f"color=c=red:s={lebar}x{tinggi}",
         "-vf", f"drawbox=x={x}:y={y}:w={sisi}:h={sisi}:color=blue:t=fill",
         "-frames:v", "1", keluar, "-y"],
        check=True)
    return keluar


def _jalankan_filter(gambar: str, vf: str) -> str:
    """Terapkan filter PRODUKSI ke gambar, kembalikan piksel mentah hasil satu frame."""
    keluar = gambar + ".raw"
    subprocess.run(
        [FFMPEG, "-v", "error", "-loop", "1", "-i", gambar, "-vf", vf,
         "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", keluar, "-y"],
        check=True)
    return keluar


def _ukuran_kotak_biru(raw_path: str, lebar: int, tinggi: int) -> tuple[int, int]:
    """(lebar, tinggi) kotak biru pada hasil — diukur dari piksel, bukan dari perkiraan."""
    with open(raw_path, "rb") as f:
        d = f.read()

    def biru(x, y):
        i = (y * lebar + x) * 3
        return d[i + 2] > 150 and d[i] < 100

    tengah_x, tengah_y = lebar // 2, tinggi // 2
    # pastikan titik tengah memang bagian dari kotak uji (kalau tidak, pengukuran tak bermakna)
    assert biru(tengah_x, tengah_y), "kotak uji tak terdeteksi di tengah — uji ini tak bermakna"

    kiri = next(x for x in range(tengah_x, -1, -1) if not biru(x, tengah_y))
    kanan = next(x for x in range(tengah_x, lebar) if not biru(x, tengah_y))
    atas = next(y for y in range(tengah_y, -1, -1) if not biru(tengah_x, y))
    bawah = next(y for y in range(tengah_y, tinggi) if not biru(tengah_x, y))
    return kanan - kiri - 1, bawah - atas - 1


def _vf(direction: str = "zoom_in", frames: int = 30) -> str:
    return AIImageProvider._build_motion_vf(direction, frames)


# ── 1. Inti cacat: proporsi gambar 2:3 HARUS selamat ────────────────────────────────────────

def test_gambar_2_3_tidak_ditarik():
    """Gambar 1024x1536 (2:3) — bentuk yang dipakai gpt-image. Kotak persegi harus TETAP persegi.

    Sebelum perbaikan hasilnya 316x374 (lonjong ~18%); sesudahnya 375x375.
    Toleransi 2 piksel = pembulatan pembagian skala, bukan pelonggaran.
    """
    with tempfile.TemporaryDirectory() as tmp:
        gambar = _gambar_uji(tmp, 1024, 1536)
        raw = _jalankan_filter(gambar, _vf())
        lebar, tinggi = _ukuran_kotak_biru(raw, 1080, 1920)
    assert abs(lebar - tinggi) <= 2, (
        f"kotak uji keluar {lebar}x{tinggi} — gambar DITARIK masuk bingkai 9:16, padahal "
        f"proporsi adalah isi gambar: wajah & badan jadi kurus memanjang di setiap video")


def test_gambar_persegi_tidak_ditarik():
    """Bentuk yang dipakai `cf-flux-schnell` (Cloudflare tak bisa diatur ukurannya)."""
    with tempfile.TemporaryDirectory() as tmp:
        gambar = _gambar_uji(tmp, 1024, 1024)
        raw = _jalankan_filter(gambar, _vf())
        lebar, tinggi = _ukuran_kotak_biru(raw, 1080, 1920)
    assert abs(lebar - tinggi) <= 2, (
        f"kotak uji keluar {lebar}x{tinggi} — gambar persegi (4 channel aktif memakainya) ditarik")


# ── 2. Nol regresi untuk model yang SUDAH benar ─────────────────────────────────────────────

def test_gambar_9_16_sudah_benar_tidak_berubah():
    """`flux-*` (fal) & `gemini-*` menghasilkan 1080x1920 sejak awal. Perbaikan ini HARAM
    mengubah hasilnya sedikit pun — mereka model paling sehat yang kita punya."""
    with tempfile.TemporaryDirectory() as tmp:
        gambar = _gambar_uji(tmp, 1080, 1920)
        raw = _jalankan_filter(gambar, _vf())
        lebar, tinggi = _ukuran_kotak_biru(raw, 1080, 1920)
    # kotak uji = min(1080,1920)//3 = 360 px, dan gambar masuk sudah seukuran bingkai ⇒ utuh
    assert abs(lebar - 360) <= 2 and abs(tinggi - 360) <= 2, (
        f"kotak uji keluar {lebar}x{tinggi}, seharusnya 360x360 — gambar yang SUDAH 9:16 ikut "
        f"terpotong/ditarik, padahal ia tak butuh perbaikan apa pun")


# ── 3. Ketiga arah gerak tunduk pada aturan yang sama ───────────────────────────────────────

@pytest.mark.parametrize("arah", ["zoom_in", "zoom_out", "pan_lr", "pan_ud", "still"])
def test_semua_arah_gerak_tidak_ditarik(arah):
    """Zoom, geser, dan diam memakai penyiapan gambar yang SAMA. Kalau perbaikan hanya dipasang di
    satu cabang, tiga cabang lain tetap merusak proporsi — dan itu tak akan terlihat sampai ada
    yang menonton video hasilnya."""
    with tempfile.TemporaryDirectory() as tmp:
        gambar = _gambar_uji(tmp, 1024, 1536)
        raw = _jalankan_filter(gambar, _vf(arah))
        lebar, tinggi = _ukuran_kotak_biru(raw, 1080, 1920)
    assert abs(lebar - tinggi) <= 3, (
        f"arah '{arah}': kotak uji keluar {lebar}x{tinggi} — proporsi tak selamat di cabang ini")


if __name__ == "__main__":
    raise SystemExit(pytest.main([__file__, "-v"]))
