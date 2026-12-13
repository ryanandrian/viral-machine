"use client";

import { useState, useEffect, useCallback, useRef, type ReactNode } from "react";
import { FlaskConical, Loader2, Lock, RefreshCw } from "lucide-react";
import ConfirmDialog from "@/components/confirm-dialog";
import { PesanGalat } from "@/components/gate-message";

// Panel TEST NICHE tanpa-publish — SATU card: tombol + konfirmasi + progres stepper NYATA + hasil video
// (aturan UX owner 2026-07-04: status & tombol aksi SATU tempat, terbaca tenant awam).
// Dipakai ADMIN (Pustaka Niche, API /api/admin/niches/[id]/test) & TENANT (Niche Studio, /api/niches/mine/test).

function Bi({ id, en }: { id: string; en: string }) { return (<><span data-id>{id}</span><span data-en>{en}</span></>); }

type TestRun = { status: string; qc_passed: boolean | null; viral_score: number | null; topic: string | null; elapsed_seconds: number | null; error_message: string | null; error_class?: string | null; youtube_video_id?: string | null; youtube_url?: string | null };
type TestProgress = { step: number; total: number; label: string; last_log: string };
export type TestInfo = { id: string; status: string; error: string | null; created_at: string; completed_at: string | null; run: TestRun | null; video_url: string | null; progress: TestProgress | null };

// Tanggal mengikuti BAHASA LAYAR. Sebelum 2026-08-02 selalu dipaksa `id-ID`, sehingga tenant
// berbahasa Inggris membaca "2 Agu 2026" di tengah panel yang seluruhnya Inggris.
const tgl = (iso: string | null, loc: string) => iso
  ? new Date(iso).toLocaleDateString(loc, { day: "numeric", month: "short", year: "numeric" }) : "—";

export default function TestNichePanel({ getUrl, postUrl, postBody, confirmMessage, title, runLabel, renderResult, onComplete, hideRefresh, hideSummary, onGate }: {
  getUrl: string;                       // GET → { test }
  postUrl: string;                      // POST → enqueue
  postBody?: Record<string, unknown>;   // body POST (tenant kirim niche_id)
  confirmMessage: ReactNode;            // pesan biaya/konsekuensi (beda admin vs tenant)
  title?: ReactNode;                    // judul panel (default: Test niche). Konteks channel: "Uji produksi".
  runLabel?: ReactNode;                 // label tombol jalankan (default: Jalankan test).
  renderResult?: (test: TestInfo) => ReactNode;  // slot hasil khusus konteks (channel: tautan YT Studio + status recover). Default: preview buffer.
  onComplete?: (test: TestInfo) => void;         // dipanggil sekali saat test selesai (done/failed) → mis. segarkan banner channel.
  hideRefresh?: boolean;                          // konteks channel: sembunyikan tombol segarkan (panel sudah auto-update).
  hideSummary?: (test: TestInfo) => boolean;
  onGate?: (g: { allowed: boolean; code: string | null } | null) => void;  // [B25] halaman induk perlu tahu: kalau uji BOLEH, jalur pemulihan yang benar adalah uji itu sendiri — bukan jalan pintas.      // konteks channel: true → ringkasan hasil terminal (badge/skor/tanggal) ikut hilang (Tutup = SEMUA info hasil hilang). Status berjalan tak terpengaruh.
}) {
  const [test, setTest] = useState<TestInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // [B24] Keadaan gerbang uji dari server. Panel admin tidak mengirim field ini → tetap null →
  // perilaku persis seperti sebelumnya (nol regresi untuk layar admin).
  const [gate, setGate] = useState<{ allowed: boolean; code: string | null } | null>(null);
  // ref, bukan dependensi `load`: induk yang mengirim fungsi baru tiap render akan membuat
  // identitas `load` berubah dan effect polling dijadwal ulang terus.
  const onGateRef = useRef(onGate); onGateRef.current = onGate;
  const terkunci = gate?.allowed === false;

  const load = useCallback(async () => {
    setLoading(true);
    const r = await fetch(getUrl);
    setLoading(false);
    if (r.ok) { const j = await r.json(); setTest(j.test); setGate(j.gate ?? null); onGateRef.current?.(j.gate ?? null); }
  }, [getUrl]);
  useEffect(() => { setTest(null); load(); }, [load]);
  useEffect(() => {
    if (!test || !["pending", "producing"].includes(test.status)) return;
    const t = setInterval(load, 5_000);
    return () => clearInterval(t);
  }, [test, load]);
  // onComplete: panggil SEKALI saat test beralih dari berjalan → selesai (done/failed). Konteks channel
  // memakainya untuk menyegarkan banner status (recover). Tak fire bila load pertama sudah terminal.
  const prevStatus = useRef<string | null>(null);
  useEffect(() => {
    if (test && ["done", "published", "qc_failed", "failed"].includes(test.status) &&
        prevStatus.current && ["pending", "producing"].includes(prevStatus.current)) {
      onComplete?.(test);
    }
    prevStatus.current = test?.status ?? null;
  }, [test, onComplete]);

  async function run() {
    setBusy(true); setErr(null);
    const r = await fetch(postUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(postBody ?? {}) });
    const j = await r.json().catch(() => ({}));
    setBusy(false); setConfirm(false);
    if (r.ok) await load();
    else setErr(j.error ?? `gagal (${r.status})`);
  }

  const running = !!test && ["pending", "producing"].includes(test.status);
  // Lama menunggu giliran mesin — dihitung dari `created_at` job, disegarkan tiap detak polling
  // yang sudah ada (bukan timer baru). null = data waktu tak tersedia.
  const menungguMenit = test?.created_at
    ? Math.max(0, Math.floor((Date.now() - new Date(test.created_at).getTime()) / 60000))
    : null;
  // Status SUKSES = done (test_nopub) ATAU published (test channel = upload privat YouTube). Keduanya terminal-sukses.
  const succeeded = !!test && ["done", "published"].includes(test.status);
  // Ringkasan hasil terminal disembunyikan bila konteks memintanya (ditutup tenant / usang) — BUKAN saat berjalan.
  const summaryQuiet = !!test && !running && !!hideSummary?.(test);

  return (
    <div style={{ padding: "0.75rem 1rem", border: "1px solid var(--border-subtle)", borderRadius: "var(--r-md)", background: "var(--bg)", marginBottom: "1rem" }}>
      <div style={{ display: "flex", alignItems: "center", gap: ".5rem", fontSize: "var(--text-xs)" }}>
        <FlaskConical size={13} style={{ color: "var(--accent)" }} />
        <strong style={{ fontSize: "var(--text-xs)" }}>{title ?? <Bi id="Test niche (tanpa publish)" en="Niche test (no publish)" />}</strong>
        {test && !summaryQuiet && (<>
          <span className={`badge ${succeeded && test.run?.qc_passed ? "badge-success" : succeeded ? "badge-warning" : test.status === "failed" ? "badge-error" : "badge-info"}`} style={{ fontSize: "0.5625rem" }}>
            {/* LENCANA STATUS — dulu HANYA bahasa Indonesia ("antre" · "berjalan…" · "gagal" ·
                "QC lolos" · "QC ada catatan"), padahal panel ini dilihat tenant berbahasa Inggris
                juga. Tertangkap 2026-08-02 saat layar dibuka dalam mode EN: seluruh panel berbahasa
                Inggris kecuali lencana ini. Pelanggaran §3.5 (teks UI wajib dwibahasa). */}
            {succeeded
              ? (test.run?.qc_passed ? <Bi id="QC lolos" en="QC passed" /> : <Bi id="QC ada catatan" en="QC has notes" />)
              : test.status === "failed" ? <Bi id="gagal" en="failed" />
              : test.status === "producing" ? <Bi id="berjalan…" en="running…" />
              : <Bi id="antre" en="queued" />}
          </span>
          {test.run?.viral_score != null && <span className="muted"><Bi id="skor" en="score" /> {test.run.viral_score}</span>}
          <span className="muted"><Bi id={tgl(test.created_at, "id-ID")} en={tgl(test.created_at, "en-US")} /></span>
        </>)}
        <span style={{ marginLeft: "auto", display: "inline-flex", gap: ".35rem" }}>
          {!hideRefresh && <button className="btn btn-ghost btn-icon btn-sm" title="Segarkan / Refresh" disabled={loading} onClick={load}><RefreshCw size={12} /></button>}
          {/* [B24 K6] Terkunci = tombol TERLIHAT terkunci sebelum ditekan (bukan hilang, bukan gagal
              setelah ditekan). Alasannya muncul di bawah bersama ajakan berlangganan. */}
          <button className="btn btn-secondary btn-sm" disabled={busy || loading || running || terkunci}
                  onClick={() => setConfirm(true)}
                  title={terkunci ? "Terkunci — lihat keterangan di bawah / Locked — see note below" : undefined}>
            {running ? <><Loader2 size={13} className="spin" /> <Bi id="Berjalan…" en="Running…" /></>
             : terkunci ? <><Lock size={13} /> <Bi id="Terkunci" en="Locked" /></>
             : <><FlaskConical size={13} /> {runLabel ?? <Bi id="Jalankan test" en="Run test" />}</>}
          </button>
        </span>
      </div>

      {/* [B32] T5 — dulu tenant tak punya cara tahu DNA mana yang dipakai: mesin memegang potret
          niche s/d 300 detik, jadi "Simpan lalu Jalankan test" bisa menguji DNA LAMA tanpa sepatah
          kata pun di layar. Jalur uji kini SELALU menyegarkan DNA; kalimat ini yang memberitahunya. */}
      <div className="muted" style={{ fontSize: "0.6875rem", marginTop: ".4rem" }}>
        <Bi id="Test selalu memakai DNA terbaru yang sudah Anda simpan."
            en="A test always uses the latest DNA you have saved." />
      </div>

      {running && (
        <div style={{ marginTop: ".6rem" }}>
          {test?.progress && test.progress.step > 0 ? (<>
            <div style={{ display: "flex", alignItems: "center", gap: ".5rem", fontSize: "var(--text-xs)", marginBottom: ".35rem" }}>
              <Loader2 size={11} className="spin" style={{ color: "var(--accent)" }} />
              <span style={{ fontWeight: 600 }}><Bi id={`Langkah ${test.progress.step}/${test.progress.total}`} en={`Step ${test.progress.step}/${test.progress.total}`} /></span>
              <span className="muted">{test.progress.label}</span>
            </div>
            <div style={{ height: 5, borderRadius: 3, background: "var(--surface-2)", overflow: "hidden" }}>
              <div style={{ height: "100%", width: `${Math.round((test.progress.step / Math.max(1, test.progress.total)) * 100)}%`, background: "var(--accent)", transition: "width .6s ease" }} />
            </div>
            {test.progress.last_log && <div className="muted mono" style={{ fontSize: "0.625rem", marginTop: ".35rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{test.progress.last_log}</div>}
          </>) : (
            /* MENUNGGU GILIRAN — dulu hanya satu kalimat tanpa keterangan apa pun, sehingga layar
               tampak macet (dilaporkan owner 2026-08-02: "seperti hang, tidak ada informasi").
               Kini disebutkan SEBABNYA (mesin mengerjakan satu produksi pada satu waktu), SUDAH
               BERAPA LAMA menunggu, dan bahwa ia mulai sendiri — tenant tak perlu menekan apa pun.
               Sengaja TIDAK menyebut channel/tenant lain yang sedang memakai mesin: itu data milik
               tenant lain. */
            <div className="muted" style={{ fontSize: "var(--text-xs)", marginTop: ".1rem" }}>
              <div style={{ display: "flex", alignItems: "center", gap: ".4rem" }}>
                <Loader2 size={11} className="spin" />
                <span><Bi id="Menunggu giliran mesin produksi…" en="Waiting for an engine slot…" /></span>
                {menungguMenit !== null && (
                  <span className="mono" style={{ fontSize: "0.625rem", opacity: 0.8 }}>
                    {menungguMenit < 1
                      ? <Bi id="baru saja" en="just now" />
                      : <Bi id={`sudah ${menungguMenit} mnt`} en={`${menungguMenit} min so far`} />}
                  </span>
                )}
              </div>
              <div style={{ fontSize: "0.625rem", marginTop: ".25rem", opacity: 0.75 }}>
                <Bi id="Mesin mengerjakan satu produksi pada satu waktu. Antrean Anda akan mulai sendiri — tak perlu menekan apa pun."
                    en="The engine runs one production at a time. Your job starts automatically — no action needed." />
              </div>
            </div>
          )}
        </div>
      )}

      {/* [B24] Penolakan gerbang datang sebagai KODE (`GATE:…`) supaya bisa tampil dwibahasa; teks
          galat lain lewat apa adanya seperti sebelumnya. */}
      {err && <div style={{ fontSize: "var(--text-xs)", marginTop: ".35rem", color: "var(--danger)" }}><PesanGalat text={err} /></div>}
      {/* Keadaan TERKUNCI: alasan + ajakan berlangganan, tampil tanpa tenant perlu menekan apa pun. */}
      {terkunci && gate?.code && !err && (
        <div style={{ fontSize: "var(--text-xs)", marginTop: ".4rem", display: "flex", gap: ".4rem", alignItems: "flex-start" }}>
          <Lock size={12} style={{ marginTop: "1px", flex: "none", color: "var(--text-secondary)" }} />
          <span className="muted"><PesanGalat text={gate.code} /></span>
        </div>
      )}
      {renderResult && test ? renderResult(test) : (<>
        {test?.error && test.status === "failed" && <div className="muted" style={{ fontSize: "var(--text-xs)", marginTop: ".35rem", color: "var(--danger)" }}><PesanGalat text={test.error} /></div>}
        {test?.status === "done" && !test.run?.qc_passed && test.run?.error_message && <div className="muted" style={{ fontSize: "var(--text-xs)", marginTop: ".35rem" }}><Bi id="Catatan QC:" en="QC note:" /> {test.run.error_message}</div>}
        {test?.video_url && (
          <video controls preload="metadata" src={test.video_url} style={{ marginTop: ".6rem", width: 168, aspectRatio: "9/16", borderRadius: 8, border: "1px solid var(--border)", background: "#000", display: "block" }} />
        )}
        {test?.status === "done" && !test.video_url && <div className="muted" style={{ fontSize: "var(--text-xs)", marginTop: ".35rem" }}><Bi id="Video sudah dibersihkan dari penyimpanan (masa simpan uji ±3 hari)." en="Video already cleaned from storage (test retention ±3 days)." /></div>}
      </>)}

      <ConfirmDialog
        open={confirm}
        title={<Bi id="Test produksi niche?" en="Test-produce this niche?" />}
        message={confirmMessage}
        confirmLabel={<Bi id="Jalankan test" en="Run test" />}
        busy={busy}
        onConfirm={run}
        onCancel={() => setConfirm(false)}
      />
    </div>
  );
}
