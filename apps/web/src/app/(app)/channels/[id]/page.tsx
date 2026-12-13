"use client";

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ExternalLink, Settings, ArrowRight, BarChart3, Calendar, Activity, Loader2, Check, Pause, Play, AlertTriangle, Mic, ShieldCheck, Sparkles, Clock, Trash2, Plus, PenLine, Image as ImageIcon, Info, Search, X, Shuffle, Upload, Lock, Video } from "lucide-react";
import { HelpDot } from "@/components/help-dot";
import { createClient } from "@/lib/supabase/client";
import { effectiveStatus, subIsProducing, TONE } from "@/lib/channel-status";
import PresetTables from "@/components/preset-tables";
import ConfirmDialog from "@/components/confirm-dialog";
import { PesanGalat, msg, pesanSukses } from "@/components/gate-message";
import { ComplianceView, type Compliance } from "@/components/compliance-view";
import { InsightsView, type Insights, type LearnedWeights } from "@/components/insights-view";
import { LearningCurveCard } from "@/components/learning-curve-card";
import RunsTable from "@/components/runs-table";
import TestNichePanel, { type TestInfo } from "@/components/test-niche-panel";
import PemulihanChannel, { resepUntuk } from "@/components/pemulihan-channel";
import "./channel-detail.css";

// D3 Channel Detail — Phase 9.3 (wired Supabase v2, anon + RLS).
// Header + Settings = data NYATA (read channels by id, write via channels RLS UPDATE — tanpa kolom
// privilege jadi aman client-side, no RPC). KPI/Overview/Runs/Analytics/Schedule = placeholder JUJUR
// (timeseries di-wire 9.4 analytics; Runs nyata di D4/D5; slot-model saat D7). Niche dikelola di Config→Niches.

function Bi({ id, en }: { id: string; en: string }) {
  return (<><span data-id>{id}</span><span data-en>{en}</span></>);
}

type ChannelRow = {
  id: string; channel_name: string | null; platform_channel_id: string | null; youtube_account_id: string | null; subscriber_count: number | null;
  niche: string | null; niche_pool: string[] | null; niche_mode: string | null; content_language: string | null;
  is_active: boolean | null; publish_privacy: string | null; ai_disclosure: boolean | null; duration_preset: number | null; publish_slots: string[] | null;
  production_paused: boolean | null; production_paused_reason: string | null;
  production_paused_class: string | null; production_paused_at: string | null;
  llm_model: string | null; llm_library: string | null; visual_mode: string | null;
  llm_account_id: string | null; tts_account_id: string | null; visual_account_id: string | null;
  tts_provider: string | null; tts_model: string | null; voice_key: string | null;
  image_quality: string | null; music_enabled: boolean | null; music_volume: number | null;
  music_default_mood: string | null; script_min_viral_score: number | null; script_max_retry: number | null;
  caption_style: Record<string, unknown> | null; hook_title_style: Record<string, unknown> | null;
  niche_hashtags: Record<string, string[]> | null;
  cta_mode: string | null; brand_name: string | null; brand_cta_text: string | null; brand_logo: string | null;
  logo_position: string | null; logo_size: number | null; logo_opacity: number | null;
  landing_link: string | null; link_position: string | null;
};
// Pool niche efektif channel — SATU logika dipakai load() (isi form) & save() (deteksi perubahan).
const poolOf = (c: ChannelRow | null): string[] => {
  if (!c) return [];
  return Array.isArray(c.niche_pool) && c.niche_pool.length ? c.niche_pool : (c.niche ? [c.niche] : []);
};
// Default caption_style — match BE DEFAULT_CAPTION_STYLE (video_renderer). Partial-override OK.
// Lebar kanvas pratinjau caption (px). Dipakai untuk menskalakan ukuran huruf & margin agar
// pratinjau = hasil video 1080px. Ubah di SATU tempat ini bila lebar kartunya berubah.
// Ukuran di dalam kanvas pratinjau ditulis relatif LEBAR KANVAS, bukan angka px tetap: mesin
// render memakai kanvas 1080px, jadi v px di sana = v/1080 bagian lebar. Dengan `cqw` pratinjau
// tetap sebanding hasil video pada lebar BERAPA PUN — syarat agar ia boleh melebar penuh di HP.
const cq = (v: number) => `calc(${v} * 100cqw / 1080)`;

// Pecah baris judul pembuka PERSIS seperti mesin (`video_renderer._add_hook_title`): kata
// ditambahkan sampai panjang baris melewati `max_chars_per_line`, lalu pindah baris. Tanpa ini
// slider "Maks. huruf per baris" tersimpan ke mesin tapi layar DIAM — tenant menggesernya dan
// mengira kenopnya rusak (teguran owner 02-Sep; kenop lahir 27-Jul `6020bbe` dan tak pernah
// dipasang ke pratinjau).
function pecahBarisHook(teks: string, maks: number): string {
  const baris: string[] = [];
  let cur = "";
  for (const kata of teks.split(/\s+/)) {
    const calon = cur ? `${cur} ${kata}` : kata;
    if (cur && calon.length > maks) { baris.push(cur); cur = kata; } else { cur = calon; }
  }
  if (cur) baris.push(cur);
  return baris.join("\n");
}
// Gaya judul pembuka bawaan — nilai SAMA dengan DEFAULT kolom channels.hook_title_style (migrasi 0177)
// dan DEFAULT di mesin render. Tiga tempat wajib seangka; uji keselarasan menjaganya.
const HOOK_DEFAULT = { enabled: true, font_name: "Anton", font_size: 58, font_color: "#FFD700",
  border_color: "#000000", outline: 4, shadow: 3, position_y_pct: 15, max_chars_per_line: 25 };
const CAP_DEFAULT = { font_name: "Anton", font_size: 68, bold: true, italic: false, shadow: 2, active_word_color: "#FFD700", inactive_word_color: "#FFFFFF", outline_color: "#000000", outline: 4, position_y_pct: 83, max_words_per_line: 3 };
// Model visual tersimpan: channels.visual_mode = "ai_image:<model>" / "ai_video:<model>" → kunci model saja.
const visualModelOf = (vm: string) => (vm.startsWith("ai_image:") || vm.startsWith("ai_video:") ? vm.slice(9) : "");
// niche_hashtags DB ({niche:["#a","#b"]}) → bentuk EDIT di layar ({niche:"#a, #b"}).
const tagsFrom = (nh: Record<string, string[]> | null | undefined): Record<string, string> =>
  Object.fromEntries(Object.entries(nh && typeof nh === "object" ? nh : {}).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : ""]));
// Nilai form yang SEHARUSNYA tampil untuk satu baris channel — SATU sumber kebenaran, dipakai load()
// (mengisi layar) DAN penghitung "belum disimpan" tiap kartu. Satu tempat = mustahil keduanya melenceng.
const formFrom = (c: ChannelRow | null) => ({
  name: c?.channel_name ?? "", clang: c?.content_language ?? "id-ID", privacy: c?.publish_privacy ?? "private", aiDisc: c?.ai_disclosure ?? true,
  targetYt: c?.platform_channel_id ?? "", ytAccountId: c?.youtube_account_id ?? "", pool: poolOf(c),
  dpreset: c?.duration_preset ?? null,
  llmProv: c?.llm_library ?? "", llmModel: c?.llm_model ?? "", llmAcct: c?.llm_account_id ?? "",
  ttsProv: c?.tts_provider ?? "", ttsModel: c?.tts_model ?? "", voiceKey: c?.voice_key ?? "", ttsAcct: c?.tts_account_id ?? "",
  imgModel: visualModelOf(c?.visual_mode ?? ""), imgQuality: c?.image_quality ?? "low", visualAcct: c?.visual_account_id ?? "",
  cap: { ...CAP_DEFAULT, ...(c?.caption_style && typeof c.caption_style === "object" ? c.caption_style : {}) } as Record<string, unknown>,
  hook: { ...HOOK_DEFAULT, ...(c?.hook_title_style && typeof c.hook_title_style === "object" ? c.hook_title_style : {}) } as Record<string, unknown>,
  tags: tagsFrom(c?.niche_hashtags),
  ctaMode: c?.cta_mode ?? "implicit", brandName: c?.brand_name ?? "", ctaText: c?.brand_cta_text ?? "",
  brandLogo: c?.brand_logo ?? "", logoPos: c?.logo_position ?? "top-right", logoSize: c?.logo_size ?? 0.12,
  logoOpacity: c?.logo_opacity ?? 0.85, landingLink: c?.landing_link ?? "", linkPos: c?.link_position ?? "bottom",
  musicOn: c?.music_enabled ?? false, musicVol: c?.music_volume ?? 0.1, musicMood: c?.music_default_mood ?? "",
  minScore: c?.script_min_viral_score ?? 75, maxRetry: c?.script_max_retry ?? 3,
});
// Pembanding nilai form yang KEBAL beda urutan kunci (cap & tags berbentuk objek) — kalau tidak, tombol
// Simpan bisa menyala terus tanpa sebab hanya karena kunci objek tersusun berbeda.
const stable = (v: unknown): string => JSON.stringify(v, (_k, x) =>
  x && typeof x === "object" && !Array.isArray(x)
    ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)))
    : x) ?? "";
const same = (a: unknown, b: unknown) => stable(a) === stable(b);
// Hashtag: bentuk yang BENAR-BENAR tersimpan dari kotak ketik ("a, #b" → ["#a","#b"]; entri kosong dibuang).
// SATU sumber — dipakai saat menyimpan DAN saat menilai "sudah berubah?".
const hashtagsOf = (t: Record<string, string>): Record<string, string[]> => {
  const nh: Record<string, string[]> = {};
  for (const [n, s] of Object.entries(t)) {
    const arr = s.split(",").map((x) => x.trim()).filter(Boolean).map((x) => (x.startsWith("#") ? x : `#${x}`));
    if (arr.length) nh[n] = arr;
  }
  return nh;
};
// Pembanding "sudah berubah?" — nilai dinormalkan SAMA PERSIS seperti saat disimpan (spasi ujung dibuang).
// Tanpa ini, mengetik "Nama " membuat tombol menyala SELAMANYA: server menyimpan "Nama", layar menahan
// "Nama ", keduanya tak pernah cocok. Kelas bug yang sama berlaku utk semua kotak teks yang di-trim.
const rapi = (v: unknown) => (typeof v === "string" ? v.trim() : v);
const sameForm = (a: unknown, b: unknown) => same(rapi(a), rapi(b));
type ModelOpt = { model_key: string; provider_key: string; display_name: string; quality_tier?: string | null; pricing?: Record<string, unknown> | null; component?: string; default_params?: Record<string, unknown> | null };
type VoiceOpt = { voice_key: string; provider_key: string; display_name: string; gender: string | null; preview_url: string | null; locale: string | null; language: string | null };

// F2-07/F1-09: status efektif terpadu = komponen bersama `lib/channel-status` (satu sumber, anti-drift).

const PALETTE = ["#6366F1", "#047857", "#9f1239", "#b45309", "#1d4ed8", "#7c3aed"];
function colorFor(id: string) { let h = 0; for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0; return PALETTE[h % PALETTE.length]; }
function initials(n: string) { const p = n.trim().split(/[\s—-]+/).filter(Boolean); return ((p[0]?.[0] ?? "C") + (p[1]?.[0] ?? "")).toUpperCase(); }

const LANGS: [string, string][] = [["id-ID", "🇮🇩 Bahasa Indonesia"], ["en-US", "🇬🇧 English"], ["ms-MY", "🇲🇾 Bahasa Malaysia"], ["fil-PH", "🇵🇭 Filipino"], ["th-TH", "🇹🇭 ภาษาไทย"], ["vi-VN", "🇻🇳 Tiếng Việt"]];
const PRIVACY: [string, string, string][] = [["private", "Privat", "Private"], ["unlisted", "Tak terdaftar", "Unlisted"], ["public", "Publik", "Public"]];
// Urutan tab = PROCESS FLOW (§10.F): siapkan → jadwalkan → produksi → pantau.
const TABS: [string, string, string][] = [["overview", "Overview", "Overview"], ["settings", "Pengaturan", "Settings"], ["schedule", "Jadwal", "Schedule"], ["runs", "Runs", "Runs"], ["analytics", "Analytics", "Analytics"], ["compliance", "Kepatuhan", "Compliance"], ["insights", "Wawasan", "Insights"]];

function Placeholder({ icon, idT, enT, href, ctaId, ctaEn }: { icon: React.ReactNode; idT: string; enT: string; href?: string; ctaId?: string; ctaEn?: string }) {
  return (
    <div className="card card-pad" style={{ textAlign: "center", padding: "3rem" }}>
      <div style={{ color: "var(--text-muted)", marginBottom: "0.75rem", display: "flex", justifyContent: "center" }}>{icon}</div>
      <p className="muted"><Bi id={idT} en={enT} /></p>
      {href && <Link href={href} className="btn btn-secondary btn-sm" style={{ marginTop: "0.75rem" }}><Bi id={ctaId!} en={ctaEn!} /> <ArrowRight size={14} /></Link>}
    </div>
  );
}

export default function ChannelDetailPage() {
  const params = useParams<{ id: string }>();
  const id = params?.id as string;
  const [supabase] = useState(() => createClient());
  const [ch, setCh] = useState<ChannelRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState("overview");

  // form (settings)
  const [name, setName] = useState("");
  const [clang, setClang] = useState("id-ID");
  const [privacy, setPrivacy] = useState("private");
  const [aiDisc, setAiDisc] = useState(true);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [testMsg, setTestMsg] = useState<string | null>(null);
  // [B25] Uji terkunci? Menentukan jalur pemulihan mana yang PANTAS ditawarkan (lihat PemulihanChannel).
  const [ujiTerkunci, setUjiTerkunci] = useState(false);
  const wasHaltedRef = useRef(false);  // latch: channel pernah halted saat sesi ini → pesan hasil pakai "aktif kembali".
  const chRef = useRef<ChannelRow | null>(null);  // nilai tersimpan SEBELUM penyegaran (pagar anti-timpa di load)
  // Siklus hidup kartu hasil uji (owner 2026-07-08: "sampai kapan muncul?") — hilang bila:
  // (1) tenant klik Tutup (localStorage per-test.id, persisten), (2) usang > test_result_ttl_hours
  // (app_config, admin-editable, fallback 24), (3) test baru menggantikan (test.id berubah).
  const [dismissedTestId, setDismissedTestId] = useState<string | null>(null);
  const [testTtlHours, setTestTtlHours] = useState(24);
  useEffect(() => { try { setDismissedTestId(localStorage.getItem(`mv:test-dismissed:${id}`)); } catch { /* non-fatal */ } }, [id]);
  const dismissTest = (testId: string) => { try { localStorage.setItem(`mv:test-dismissed:${id}`, testId); } catch { /* non-fatal */ } setDismissedTestId(testId); };
  const [confirmCfg, setConfirmCfg] = useState<null | { title: React.ReactNode; message: React.ReactNode; confirmLabel: React.ReactNode; confirmClass: string; onConfirm: () => void }>(null);
  // F2-07/F1-09: status efektif
  const [sub, setSub] = useState<string | null>(null);
  // `missing` = LABEL (kunci mesin — checklist di bawah mencocokkan katanya, JANGAN diubah).
  // `reasons` = alasan BERSTRUKTUR (migr 0204): menjawab yang label tak bisa jawab — "belum dipilih"
  // vs "pilihan Anda sudah dipensiunkan penyedianya".
  type Alasan = { slot: string; code: string; model: string; provider: string; provider_name: string | null };
  const [rd, setRd] = useState<{ ready: boolean; missing: string[]; reasons?: Alasan[] } | null>(null);
  // [11-Sep] Kabar PEMULIHAN. Owner memperbaiki channel yang mati 6 hari, menekan Simpan, dan
  // yang layar katakan hanyalah "Tersimpan" — padahal pada detik itu channel berubah dari
  // TERHENTI menjadi BERJALAN dan mesin mulai bekerja. Owner tak diberi tahu, lalu menebak:
  // tombol uji masih terpampang ⇒ ia mengira wajib menguji ⇒ ujinya mengantre 12 menit.
  // Layar SUDAH memegang jawabannya (`rd.ready`); ia hanya tak pernah mengatakannya.
  const [pulihMsg, setPulihMsg] = useState(false);
  const rdRef = useRef<{ ready: boolean } | null>(null);
  // F2-13b: data per-channel utk tab (channel_insights + production_runs + publish_slots)
  const [chCmp, setChCmp] = useState<Compliance | null>(null);
  const [chIns, setChIns] = useState<Insights | null>(null);
  const [chLearned, setChLearned] = useState<LearnedWeights>(null);  // formula adaptif S3-A (tenant-wide)
  const [chRunStats, setChRunStats] = useState<{ total: number; success: number; failed: number; review: number } | null>(null);  // COUNT penuh utk KPI tab Analytics
  // [§8f/15-Agu] GOLONGAN CADANGAN untuk rem yang menyala SEBELUM kolom `production_paused_class`
  // ada (migr 0196, 3-Agu). Migrasi itu hanya MENAMBAH kolom — nol pengisian baris lama — dan
  // komentar kolomnya bahkan menuliskan sendiri "NULL = rem menyala sebelum kolom ini ada". Keadaan
  // itu ditulis, lalu tak pernah ditangani.
  //
  // Akibatnya BUKAN sekadar pesan kurang tajam: `PemulihanChannel` memilih judul, penjelasan, tombol
  // tindakan, DAN jalur pemulihan dari golongan ini. Kosong ⇒ tenant diarahkan ke "Pulihkan produksi"
  // padahal sebabnya mungkin menuntut tindakan dulu — tekan tanpa memperbaiki = gagal lagi, direm
  // lagi (insiden 3-Agu). Terukur: 2 channel tenant BERBAYAR diam 13 & 24 hari sambil membaca
  // "kami belum bisa memastikan penyebabnya", padahal golongannya TERSIMPAN RAPI di catatan
  // produksi mereka sendiri (`model_unavailable` untuk Abyss ID — panelnya sudah ada: "Ganti model").
  const [kelasCadangan, setKelasCadangan] = useState<string | null>(null);
  const [slots, setSlots] = useState<string[]>([]);
  const [newSlot, setNewSlot] = useState("");
  const [slotMsg, setSlotMsg] = useState<string | null>(null);
  const [savingSlot, setSavingSlot] = useState(false);
  const [totalVids, setTotalVids] = useState<number | null>(null);  // = Video terbit (videos.published) per channel (std 0098)
  const [chAnalytics, setChAnalytics] = useState<{ published_videos: number; total_views: number; avg_engagement: number | null } | null>(null);
  // F2-03: pemilih AI per-channel (model + voice). Katalog dari ai_models/tts_profiles/voice_catalog (RLS read).
  const [llmOpts, setLlmOpts] = useState<ModelOpt[]>([]);
  const [imgOpts, setImgOpts] = useState<(ModelOpt & { component: string })[]>([]);  // generator visual: image + video (BUKAN library/footage)
  const [ttsOpts, setTtsOpts] = useState<{ provider_key: string; display_name: string }[]>([]);
  const [ttsModelOpts, setTtsModelOpts] = useState<ModelOpt[]>([]);  // ai_models component='tts' (migr 0087)
  const [usdIdr, setUsdIdr] = useState<number>(0);  // kurs tampilan biaya model (0 = belum tersedia)
  // Satuan harga per jenis model — dari cermin registry KODE (`catalog_valid_values`, migr 0209).
  // [23-Agu] Dulu satuannya diketik di layar ini: `llm → /1jt token · tts → /1jt karakter ·
  // SELAIN ITU → /gambar`. Cabang itu lahir saat baru ada 3 jenis, dan sejak model VIDEO ada,
  // harga model video tampil "≈ Rp —/gambar" — salah, tanpa suara. Kini nol satuan di kode layar.
  const [satuanHarga, setSatuanHarga] = useState<{ field: string; value: string; label: string }[]>([]);
  const [voiceAll, setVoiceAll] = useState<VoiceOpt[]>([]);
  const [llmProv, setLlmProv] = useState("");     // penyedia LLM (= llm_library); pilih DULU, lalu model
  const [llmModel, setLlmModel] = useState("");
  const [visualProv, setVisualProv] = useState(""); // penyedia visual; pilih DULU, lalu model (image/video)
  const [imgModel, setImgModel] = useState("");  // Visual v2 = generator AI (gambar/video); footage/library Pexels dibuang
  const [ttsProv, setTtsProv] = useState("");
  const [ttsModel, setTtsModel] = useState("");  // model TTS dipilih tenant (eleven_turbo/multilingual/flash; tts-1/hd)
  const [voiceKey, setVoiceKey] = useState("");
  // Pemutar contoh suara — kelas SAMA dgn admin PlayBtn: ▶/⏹ toggle, satu audio, auto-stop (owner 2026-07-06)
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playingVoice, setPlayingVoice] = useState<string | null>(null);
  const toggleVoice = (k: string, url: string) => {
    if (playingVoice === k) { audioRef.current?.pause(); audioRef.current = null; setPlayingVoice(null); return; }
    audioRef.current?.pause();
    const a = new Audio(url); a.onended = () => setPlayingVoice(null);
    a.play().catch(() => setPlayingVoice(null));
    audioRef.current = a; setPlayingVoice(k);
  };
  useEffect(() => () => { audioRef.current?.pause(); }, []);
  const [savingAi, setSavingAi] = useState("");  // elemen yg sedang disimpan ("llm"/"tts"/"visual")
  const [aiMsg, setAiMsg] = useState<{ el: string; text: string; ok: boolean } | null>(null);
  // Kunci AI = tenant-wide POOL di Page Credential (/integrations). Channel pilih penyedia→model→voice→AKUN.
  // provMap: provider_key → {display_name, auth_type, key_group(vendor)}. Akun dari tenant_ai_accounts (status valid).
  const [provMap, setProvMap] = useState<Record<string, { name: string; auth: string; kg: string }>>({});
  const [aiAccts, setAiAccts] = useState<{ id: string; provider_key: string; key_group: string; label: string; status: string }[]>([]);
  const [llmAcct, setLlmAcct] = useState("");      // channels.llm_account_id (kosong = auto akun tunggal vendor)
  const [ttsAcct, setTtsAcct] = useState("");      // channels.tts_account_id
  const [visualAcct, setVisualAcct] = useState(""); // channels.visual_account_id
  // F2-03: knob operasional per-channel (mutu & biaya — hak tenant)
  const [imgQuality, setImgQuality] = useState("low");
  const [musicOn, setMusicOn] = useState(false);
  const [musicVol, setMusicVol] = useState(0.1);
  const [musicMood, setMusicMood] = useState("");
  const [minScore, setMinScore] = useState(75);
  const [maxRetry, setMaxRetry] = useState(3);
  const [savingOps, setSavingOps] = useState(false);
  const [opsMsg, setOpsMsg] = useState<string | null>(null);
  // F2-02: caption styling (subtitle on-screen) + hashtag per-niche → channels (brand skin)
  const [cap, setCap] = useState<Record<string, unknown>>(CAP_DEFAULT);
  const [hook, setHook] = useState<Record<string, unknown>>(HOOK_DEFAULT);
  const [savingHook, setSavingHook] = useState(false);
  const [hookMsg, setHookMsg] = useState<string | null>(null);
  const [tags, setTags] = useState<Record<string, string>>({}); // niche → "#a, #b" (editing)
  const [savingBrand, setSavingBrand] = useState(false);
  const [brandMsg, setBrandMsg] = useState<string | null>(null);
  const [savingHash, setSavingHash] = useState(false);
  const [hashMsg, setHashMsg] = useState<string | null>(null);
  // F2-04: branded (CTA/logo/landing) per-channel → channels (DB+BE sudah ada, migr 0015)
  const [ctaMode, setCtaMode] = useState("implicit");
  const [brandName, setBrandName] = useState("");
  const [ctaText, setCtaText] = useState("");
  const [brandLogo, setBrandLogo] = useState("");
  const [logoPos, setLogoPos] = useState("top-right");
  const [logoSize, setLogoSize] = useState(0.12);
  const [logoOpacity, setLogoOpacity] = useState(0.85);
  const [landingLink, setLandingLink] = useState("");
  const [linkPos, setLinkPos] = useState("bottom");
  const [savingBr2, setSavingBr2] = useState(false);
  const [br2Msg, setBr2Msg] = useState<string | null>(null);
  const [logoUploading, setLogoUploading] = useState(false);

  async function saveBranded() {
    setBr2Msg(null); setSavingBr2(true);
    const { error } = await supabase.from("channels").update({
      cta_mode: ctaMode, brand_name: brandName.trim() || null, brand_cta_text: ctaText.trim() || null,
      brand_logo: brandLogo.trim() || null, logo_position: logoPos, logo_size: logoSize, logo_opacity: logoOpacity,
      landing_link: landingLink.trim() || null, link_position: linkPos,
    }).eq("id", id);
    setSavingBr2(false);
    setBr2Msg(error ? `Gagal: ${error.message}` : "Tersimpan");
    if (!error) load();
  }
  async function uploadLogo(file: File) {
    setBr2Msg(null); setLogoUploading(true);
    try {
      const fd = new FormData(); fd.append("file", file); fd.append("channel_id", id);
      const res = await fetch("/api/channels/upload-logo", { method: "POST", body: fd });
      const j = await res.json().catch(() => ({}));
      if (res.ok) { setBrandLogo(j.public_url); setBr2Msg(`Logo terupload (${j.width}×${j.height}px) — klik “Simpan” untuk menerapkan.`); }
      else setBr2Msg(j.error || "Upload gagal");
    } catch (e) { setBr2Msg(`Error: ${(e as Error).message}`); }
    setLogoUploading(false);
  }
  const capNum = (k: string, d: number) => Number((cap[k] as number) ?? d);
  const hookNum = (k: string, d: number) => Number((hook[k] as number) ?? d);
  const hookStr = (k: string, d: string) => String((hook[k] as string) ?? d);
  const capStr = (k: string, d: string) => String((cap[k] as string) ?? d);

  async function saveCaption() {
    setBrandMsg(null); setSavingBrand(true);
    const { error } = await supabase.from("channels").update({ caption_style: cap }).eq("id", id);
    setSavingBrand(false);
    setBrandMsg(error ? `Gagal: ${error.message}` : "Tersimpan");
    if (!error) load();
  }
  async function saveHook() {
    setHookMsg(null); setSavingHook(true);
    const { error } = await supabase.from("channels").update({ hook_title_style: hook }).eq("id", id);
    setSavingHook(false);
    setHookMsg(error ? `Gagal: ${error.message}` : "Tersimpan");
    if (!error) load();
  }
  async function saveHashtags() {
    setHashMsg(null); setSavingHash(true);
    const { error } = await supabase.from("channels").update({ niche_hashtags: hashtagsOf(tags) }).eq("id", id);
    setSavingHash(false);
    setHashMsg(error ? `Gagal: ${error.message}` : "Tersimpan");
    if (!error) load();
  }

  async function saveOps() {
    setOpsMsg(null); setSavingOps(true);
    const { error } = await supabase.from("channels").update({
      music_enabled: musicOn, music_volume: musicVol,
      music_default_mood: musicMood.trim() || null,
      script_min_viral_score: minScore, script_max_retry: maxRetry,
    }).eq("id", id);
    setSavingOps(false);
    setOpsMsg(error ? `Gagal: ${error.message}` : "Tersimpan");
    if (!error) load();
  }

  // F2-03 simpan AI per-ELEMEN (card terpisah §2.2). Hanya penyedia/model/voice → channels (RLS UPDATE).
  // Kunci TIDAK lagi di sini — di Page Credential (/integrations), worker resolusi dari tenant_ai_accounts.
  async function saveAiPart(el: string, patch: Record<string, unknown>) {
    setAiMsg(null); setSavingAi(el);
    const { error } = await supabase.from("channels").update(patch).eq("id", id);
    setSavingAi("");
    setAiMsg({ el, text: error ? msg("save_failed", error.message) : "Tersimpan", ok: !error });
    if (!error) load();
  }
  // [Fix 20-Jul, insiden MVT] PAKET SATU SLOT WAJIB SEPADAN: akun(kunci) harus milik vendor
  // penyedia terpilih di slot itu. Dulu ganti-penyedia tak me-reset akun → tersimpan paket campuran
  // (kunci OpenAI dikirim ke Groq → 401 menyesatkan). Lapis-1: pill penyedia me-reset akun.
  // Lapis-2 (di sini): Simpan MENOLAK pasangan tak sepadan — juga menyembuhkan data basi lama:
  // akun tersimpan yang tak sepadan otomatis DIKOSONGKAN (= "auto akun tunggal vendor", perilaku sah).
  // Hasil: {ok, acct} — mismatch + vendor ber-BANYAK akun → tolak (user wajib memilih, jangan ditebak);
  // mismatch + vendor ber-0/1 akun → normalisasi ke "" (auto = satu-satunya akun; terlihat di pill "(otomatis)").
  const coherentAcct = (provider: string, acct: string): { ok: boolean; acct: string } => {
    if (!acct || !provider) return { ok: true, acct };
    const as = acctsFor(provider);
    if (as.some((a) => a.id === acct)) return { ok: true, acct };
    if (as.length > 1) return { ok: false, acct: "" };
    return { ok: true, acct: "" };
  };
  const MISMATCH_MSG = "Akun (kunci) yang tersimpan bukan milik penyedia ini — pilih akun di baris \"Akun (kunci)\" lalu Simpan lagi. / The saved key account doesn't belong to this provider — pick an account in the \"Account (key)\" row, then Save again.";
  const saveLlm = () => {
    const c = coherentAcct(llmProv, llmAcct);
    if (c.acct !== llmAcct) setLlmAcct(c.acct);
    if (!c.ok) { setAiMsg({ el: "llm", ok: false, text: MISMATCH_MSG }); return; }
    return saveAiPart("llm", { llm_model: llmModel || null, llm_library: llmProv || null, llm_account_id: c.acct || null });
  };
  const saveTts = () => {
    const c = coherentAcct(ttsProv, ttsAcct);
    if (c.acct !== ttsAcct) setTtsAcct(c.acct);
    if (!c.ok) { setAiMsg({ el: "tts", ok: false, text: MISMATCH_MSG }); return; }
    return saveAiPart("tts", { tts_provider: ttsProv || null, tts_model: ttsModel || null, voice_key: voiceKey || null, tts_account_id: c.acct || null });
  };
  const saveVisual = async () => {
    // Prefix generator dari component model terpilih: image → ai_image:, video → ai_video: (no footage/library).
    const vModel = imgOpts.find((m) => m.model_key === imgModel);
    const visual_mode = imgModel && vModel ? `${vModel.component === "video" ? "ai_video" : "ai_image"}:${imgModel}` : null;
    const c = coherentAcct(visualProv, visualAcct);
    if (c.acct !== visualAcct) setVisualAcct(c.acct);
    if (!c.ok) { setAiMsg({ el: "visual", ok: false, text: MISMATCH_MSG }); return; }
    await saveAiPart("visual", { visual_mode, image_quality: imgQuality, visual_account_id: c.acct || null });
    // [B6] F3-rev (fix deadlock telur-ayam): SIMPAN lalu TUNTUN — pasangan belum serasi tetap
    // ditolak server (STEP 0) sebelum biaya; pesan memandu langkah berikutnya.
    const _presetMode = ch?.duration_preset != null ? presetModes[ch.duration_preset] : undefined;
    if (vModel?.component === "video" && _presetMode !== "ai_video")
      setAiMsg({ el: "visual", ok: true, text: msg("saved_need_video_preset") });
    else if (vModel && vModel.component !== "video" && _presetMode === "ai_video")
      setAiMsg({ el: "visual", ok: true, text: msg("saved_leave_video_preset") });
  };
  // Akun valid utk vendor penyedia terpilih (untuk pemilih akun; auto bila 1, pilih bila >1).
  const acctsFor = (provider: string) => {
    const kg = provMap[provider]?.kg || provider;
    return aiAccts.filter((a) => a.key_group === kg && a.status === "valid");
  };
  // Pemilih AKUN per-elemen: penyedia gratis → null; 0 akun → link Kredensial; 1 → auto; >1 → pilih.
  const acctPicker = (provider: string, sel: string, setSel: (v: string) => void) => {
    if (!provider || provMap[provider]?.auth === "none") return null;
    const as = acctsFor(provider);
    return (
      <div className="fld-row"><div className="k"><Bi id="Akun (kunci)" en="Account (key)" /></div>
        <div className="radio-row">
          {as.length === 0 && <span className="muted" style={{ fontSize: "var(--text-xs)" }}><Bi id="Belum ada kunci — " en="No key — " /><Link href="/integrations" className="link"><Bi id="lengkapi di Kredensial" en="add in Credentials" /></Link></span>}
          {as.length === 1 && <span className="muted" style={{ fontSize: "var(--text-xs)" }}>{as[0].label} ✓ <Bi id="(otomatis)" en="(auto)" /></span>}
          {as.length > 1 && as.map((a) => <span key={a.id} className={`radio-pill${sel === a.id ? " sel" : ""}`} onClick={() => setSel(a.id)}>{a.label}</span>)}
        </div></div>
    );
  };

  // C3: editor niche per-channel — pilih dari ENTITLEMENT tenant (pool); mode disimpulkan dari jumlah; tulis via RPC.
  // Katalog font = tabel `fonts` (SATU sumber, dibaca mesin render juga). Dulu 5 nama di-hardcode di
  // sini padahal server render cuma punya 1 file → 4 pilihan diam-diam jadi font sistem yang lain.
  const [fontOpts, setFontOpts] = useState<{ name: string; file_url: string; ass_scale: number }[]>([]);
  const [nicheOpts, setNicheOpts] = useState<{ id: string; name: string }[]>([]);
  const [nicheMsg, setNicheMsg] = useState<string | null>(null);
  const [pool, setPool] = useState<string[]>([]);                 // niche_pool channel (1=fixed, >1=random)
  const [nicheSearch, setNicheSearch] = useState("");             // kotak cari (skala ratusan)
  const [nicheDefaults, setNicheDefaults] = useState<Record<string, string[]>>({}); // niches.default_hashtags (placeholder hashtag)

  // Preset durasi per-channel (channels.duration_preset) — kolom "bersih", tulis via RLS UPDATE langsung.
  const [dpreset, setDpreset] = useState<number | null>(null);
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetMsg, setPresetMsg] = useState<string | null>(null);
  // [B6] F3: render_mode per-preset (duration_presets) — gating input preset⇄model video (§3.1 anti-human-error).
  const [presetModes, setPresetModes] = useState<Record<number, string>>({});

  // YouTube = bagian IDENTITAS channel (kartu 1): pilih KONEKSI (pool tenant_youtube_accounts, diatur di
  // /integrations) + channel TUJUAN (channels.platform_channel_id). Disimpan bareng identitas via save().
  const [targetYt, setTargetYt] = useState("");
  const [ytAccountId, setYtAccountId] = useState("");
  // [B11] Batch 1.7 — koneksi berwajah (nama+foto) + used_by (cegatan redundant di picker).
  const [ytAccounts, setYtAccounts] = useState<{ id: string; label: string; status: string | null; yt_channel_id: string | null; connected: boolean; yt_channel_title?: string | null; yt_channel_thumb?: string | null; used_by?: { id: string; channel_name: string }[] }[]>([]);
  const [ytFlash, setYtFlash] = useState<{ kind: "connected" | "already" | "error"; text: string } | null>(null);
  const [ytConnBusy, setYtConnBusy] = useState(false);

  async function savePreset() {
    setPresetMsg(null);
    setSavingPreset(true);
    const { error } = await supabase.from("channels").update({ duration_preset: dpreset }).eq("id", id);
    setSavingPreset(false);
    // [B6] F3-rev (fix deadlock telur-ayam, owner 2026-07-14): SIMPAN lalu TUNTUN (bukan blokir dua arah
    // yang saling menunggu). Pasangan preset⇄model yang belum koheren tetap DITOLAK server (STEP 0)
    // SEBELUM biaya — pesan di sini memandu langkah berikutnya.
    const _mode = dpreset != null ? presetModes[dpreset] : undefined;
    const _savedVm = ch?.visual_mode ?? "";
    if (error) setPresetMsg(`Gagal: ${error.message}`);
    else if (_mode === "ai_video" && !_savedVm.startsWith("ai_video:"))
      setPresetMsg(msg("duration_need_video_model"));
    else if (_mode !== "ai_video" && _savedVm.startsWith("ai_video:"))
      setPresetMsg(msg("duration_need_image_model"));
    else setPresetMsg(msg("duration_saved"));
    if (!error) load();
  }

  // F2-13b: jadwal publish per-channel (RPC set_channel_publish_slots — sama dgn MAIN /jadwal, scope channel ini).
  async function saveSlots(next: string[]) {
    setSavingSlot(true); setSlotMsg(null);
    const sorted = Array.from(new Set(next.map((t) => t.trim()).filter(Boolean))).sort();
    const { error } = await supabase.rpc("set_channel_publish_slots", { p_channel_id: id, p_slots: sorted });
    setSavingSlot(false);
    if (error) { setSlotMsg(msg("save_failed", error.message)); return; }
    setSlots(sorted); setSlotMsg(msg("schedule_saved"));
  }

  // Hasil uji KHUSUS channel (renderResult TestNichePanel) — sopan (target tenant Indonesia), sebut model
  // bermasalah saat gagal, tautan YouTube Studio saat sukses. Status channel (recover) via banner yg disegarkan.
  // 1a/1c: petunjuk budget di pill model — badge tier + tag Gratis + tooltip harga (Rp via usdIdr).
  const TIER_LABEL: Record<string, { id: string; en: string }> = {
    basic: { id: "Basic", en: "Basic" }, standard: { id: "Standard", en: "Standard" },
    premium: { id: "Premium", en: "Premium" }, fast: { id: "Cepat", en: "Fast" },
  };
  // Pemilih model menyaring `is_active=true`, jadi begitu sebuah model dimatikan, pilihan yang
  // SUDAH dipakai tenant HILANG dari daftar: tenant melihat titik merah + daftar tanpa pilihannya
  // + nol penjelasan (insiden 17-Agu, 4 channel diam 4 hari). Pil di bawah mengembalikannya
  // supaya TERLIHAT — tapi TERKUNCI. Melihat ≠ memilih: jalur simpan (`saveAiPart`) tidak
  // memvalidasi katalog dan trigger aktivasi hanya menyala saat TRANSISI aktif, jadi pil yang
  // bisa diklik justru akan MENAMBAH channel menggantung baru.
  const pilMati = (dipilih: string, opsi: { model_key: string }[]) =>
    dipilih && !opsi.some((m) => m.model_key === dipilih) ? (
      <span className="radio-pill sel" aria-disabled="true"
            title="Model ini sudah tidak tersedia di penyedianya — pilih penggantinya">
        {dipilih} · <Bi id="tidak lagi tersedia" en="no longer available" />
      </span>
    ) : null;
  const isFreeModel = (m: ModelOpt) => provMap[m.provider_key]?.auth === "none";
  function priceTitle(m: ModelOpt, comp: string): string {
    if (isFreeModel(m)) return "Gratis — tanpa biaya";
    const p = m.pricing as Record<string, number | null> | null;
    if (!p) return "Harga belum tersedia";
    const rp = (usd?: number | null) => usd != null && usdIdr ? `Rp${Math.round(usd * usdIdr).toLocaleString("id-ID")}` : (usd != null ? `$${usd}` : "—");
    const satuan = satuanHarga.filter((u) => u.field === `pricing_unit:${comp}`);
    const bagian = satuan.filter((u) => p[u.value] != null).map((u) => `${rp(p[u.value])}${u.label}`);
    return bagian.length ? `≈ ${bagian.join(" · ")}` : "Harga belum tersedia";
  }
  function ModelBadges({ m }: { m: ModelOpt }) {
    const t = m.quality_tier ? TIER_LABEL[m.quality_tier] : null;
    if (isFreeModel(m)) return <span className="badge badge-success" style={{ fontSize: ".55rem", marginLeft: 5 }}><Bi id="Gratis" en="Free" /></span>;
    return t ? <span className="badge badge-default" style={{ fontSize: ".55rem", marginLeft: 5 }}><Bi id={t.id} en={t.en} /></span> : null;
  }

  function failStageInfo(test: TestInfo): { stage: string; model: string | null } {
    // Tahap = slot MANA yang gagal. Datanya hanya ada di teks galat (tak ada kolom step di baris
    // uji), jadi tetap dari teks — tapi kalimat ANJURANNYA dibaca dari kelas galat (lihat bawah).
    const msg = ((test.run?.error_message as string) || test.error || "").toLowerCase();
    if (/tts|suara|voice|eleven|audio/.test(msg))
      return { stage: "Membuat suara (TTS)", model: `${provMap[ttsProv]?.name ?? ttsProv}${ttsModel ? ` — ${ttsModel}` : ""}` };
    if (/image|visual|gambar|render|clip/.test(msg))
      return { stage: "Membuat visual", model: imgModel ? `${provMap[visualProv]?.name ?? visualProv} — ${imgModel}` : null };
    if (/script|llm|naskah|hook|prompt/.test(msg))
      return { stage: "Membuat naskah (LLM)", model: `${provMap[llmProv]?.name ?? llmProv}${llmModel ? ` — ${llmModel}` : ""}` };
    return { stage: "produksi", model: null };
  }
  // [12-Des] ANJURAN mengikuti KELAS galat (§9 SSOT), bukan disimpulkan dari ada-tidaknya nama model.
  // Dulu SEMUA kegagalan berbunyi "periksa kredensial atau kredit AI" — termasuk saat OpenAI
  // MEMATIKAN modelnya (`gpt-image-1-mini`, 1 Des 2026), dan tenant yang mengisi ulang kredit
  // tak mengubah apa pun. Anjuran per-kelas SUDAH ada (`components/pemulihan-channel.tsx`
  // `resepUntuk`), jadi tak ada kalimat baru di sini: kelas yang menambah pesan otomatis.
  // Siklus hidup hasil uji (SATU predikat utk kartu + ringkasan badge/skor/tanggal — Tutup = SEMUA hilang):
  // ditutup tenant (per-test.id) ATAU usang > TTL → panel kembali tenang (hanya tombol uji).
  function isResultHidden(test: TestInfo): boolean {
    if (!["done", "published", "failed"].includes(test.status)) return false;
    if (dismissedTestId === test.id) return true;
    const endAt = new Date(test.completed_at || test.created_at).getTime();
    return Number.isFinite(endAt) && Date.now() - endAt > testTtlHours * 3_600_000;
  }
  function channelTestResult(test: TestInfo) {
    const s: React.CSSProperties = { fontSize: "var(--text-sm)", marginTop: ".5rem", lineHeight: 1.55 };
    if (isResultHidden(test)) return null;
    const closeBtn = (
      <button className="btn btn-ghost btn-sm" style={{ marginLeft: "auto", flexShrink: 0 }} onClick={() => dismissTest(test.id)} title="Tutup pesan ini"><X size={13} /> <Bi id="Tutup" en="Close" /></button>
    );
    if (["done", "published"].includes(test.status)) {
      const vid = test.run?.youtube_video_id as string | undefined;
      const studio = vid ? `https://studio.youtube.com/video/${vid}/edit` : (test.run?.youtube_url as string | undefined);
      return (
        <div style={{ ...s, padding: ".6rem .75rem", borderRadius: "var(--r-md)", background: "var(--success-soft, #e6f7ec)", color: "var(--text-primary)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: ".5rem" }}><span style={{ fontWeight: 600 }}>✓ <Bi id="Uji berhasil." en="Test succeeded." />{wasHaltedRef.current && <> <Bi id="Channel Anda telah aktif kembali." en="Your channel is active again." /></>}</span>{closeBtn}</div>
          {!test.run?.qc_passed && test.run?.error_message && <div className="muted" style={{ fontSize: "var(--text-xs)", marginTop: ".25rem" }}><Bi id="Catatan QC:" en="QC note:" /> {test.run.error_message as string}</div>}
          <div style={{ marginTop: ".4rem" }}><Bi id="Silakan evaluasi hasil uji ini di YouTube Studio Anda:" en="Please review this test in your YouTube Studio:" /></div>
          {studio && <a className="btn btn-secondary btn-sm" href={studio} target="_blank" rel="noopener noreferrer" style={{ marginTop: ".4rem", textDecoration: "none" }}><ExternalLink size={13} /> <Bi id="Buka di YouTube Studio" en="Open in YouTube Studio" /></a>}
          {/* Studio membuka link edit di bawah identitas channel yang AKTIF di sesi browser — akun Google
              ber-multi-channel yang sedang di channel lain akan melihat "Oops, something went wrong"
              (fenomena Google; URL edit tak bisa memaksa identitas). Pagar terbaik = edukasi di titik klik. */}
          {studio && <div className="muted" style={{ fontSize: "var(--text-xs)", marginTop: ".35rem" }}><Bi id={`Bila Studio menampilkan "Oops, something went wrong": channel yang sedang aktif di YouTube Studio Anda bukan "${ch?.channel_name ?? "channel ini"}". Klik foto profil di Studio → Ganti akun → pilih "${ch?.channel_name ?? "channel ini"}", lalu buka tautan ini lagi.`} en={`If Studio shows "Oops, something went wrong": the channel currently active in your YouTube Studio is not "${ch?.channel_name ?? "this channel"}". Click your avatar in Studio → Switch account → pick "${ch?.channel_name ?? "this channel"}", then open this link again.`} /></div>}
        </div>
      );
    }
    if (test.status === "failed") {
      const f = failStageInfo(test);
      // [12-Des] Anjuran per-KELAS (§9), bukan tebakan "kredensial atau kredit" untuk semua sebab.
      // `model_unavailable` → "ganti model" (tak ada kredit yang bisa memperbaikinya).
      const kelas = (test.run?.error_class as string | null) || null;
      const resep = kelas ? resepUntuk(kelas) : null;
      // `aksi` hanya ditawarkan bila id channel sudah termuat (halaman masih memuat → tak ada tautan
      // menggantung). Dipanggil SEKALI, bukan tiga kali.
      const aksi = ch?.id ? resep?.aksi?.(ch.id) ?? null : null;
      return (
        <div style={{ ...s, padding: ".6rem .75rem", borderRadius: "var(--r-md)", background: "var(--warning-soft, #fdf0e3)", color: "var(--text-primary)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: ".5rem" }}><span style={{ fontWeight: 600 }}>⚠ <Bi id={`Mohon maaf, uji belum berhasil pada tahap: ${f.stage}.`} en={`Sorry, the test did not succeed at stage: ${f.stage}.`} /></span>{closeBtn}</div>
          <div style={{ marginTop: ".35rem" }}>
            {kelas && resep
              ? <>
                  <Bi id={`${resep.judul_id}.`} en={`${resep.judul_en}.`} />{" "}
                  <Bi id={resep.jelas_id} en={resep.jelas_en} />
                  {aksi && <a href={aksi.href} style={{ marginLeft: ".4rem" }}><Bi id={aksi.label_id} en={aksi.label_en} /></a>}
                </>
              : f.model
              ? <Bi id={`Mohon periksa kembali kredensial atau kredit AI untuk ${f.model}, lalu silakan lakukan uji kembali.`} en={`Please re-check the AI credential or credit for ${f.model}, then kindly run the test again.`} />
              : <Bi id="Mohon periksa kembali kredensial atau kredit AI Anda, lalu silakan lakukan uji kembali." en="Please re-check your AI credential or credit, then kindly run the test again." />}
          </div>
          {wasHaltedRef.current && <div className="muted" style={{ fontSize: "var(--text-xs)", marginTop: ".35rem" }}><Bi id="Channel akan aktif kembali setelah satu uji berhasil." en="The channel will be active again once one test succeeds." /></div>}
        </div>
      );
    }
    return null;
  }
  // Konfirmasi ringan — Pause menghentikan produksi baru channel ini.
  function askPause() {
    setConfirmCfg({
      title: <Bi id="Jeda produksi channel ini?" en="Pause this channel's production?" />,
      message: <Bi id="Produksi video baru akan berhenti sampai Anda aktifkan lagi. Tidak memakai kredit, dan bisa dilanjutkan kapan saja." en="New video production will stop until you resume. It uses no credit and can be resumed anytime." />,
      confirmLabel: <Bi id="Ya, jeda" en="Yes, pause" />,
      confirmClass: "btn-default",
      onConfirm: () => { setConfirmCfg(null); pausePlay(false); },
    });
  }


  // F2-07: pause/play (toggle is_active). Play hanya bila readiness lengkap (gerbang aktivasi).
  async function pausePlay(toActive: boolean) {
    setErr(null); setBusy(true);
    // Gerbang: aktivasi HANYA bila readiness terbaca DAN ready. rd null (cek gagal) → JANGAN izinkan (default aman).
    if (toActive && (!rd || !rd.ready)) { setBusy(false); setTab("settings"); return setTestMsg(msg("activate_incomplete")); }
    const { error } = await supabase.from("channels").update({ is_active: toActive }).eq("id", id);
    setBusy(false);
    if (error) return setErr(error.message);
    load();
  }

  // [B24 §10c] Lepas rem darurat TANPA memproduksi apa pun — jalur buka saat tombol uji terkunci
  // tapi produksi rutin masih boleh jalan (masa tenggang / jatah masa coba habis).
  async function pulihkanProduksi() {
    setErr(null); setBusy(true); setTestMsg(null);
    const r = await fetch(`/api/channels/${id}/resume`, { method: "POST" });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setErr(j.error ?? `gagal (${r.status})`);
    load();
  }

  const load = useCallback(async () => {
    const { data: { user } } = await supabase.auth.getUser();
    const { data } = await supabase.from("channels")
      .select("id,channel_name,platform_channel_id,youtube_account_id,subscriber_count,niche,niche_pool,niche_mode,content_language,is_active,publish_privacy,ai_disclosure,duration_preset,publish_slots,production_paused,production_paused_reason,production_paused_class,production_paused_at,llm_model,llm_library,visual_mode,llm_account_id,tts_account_id,visual_account_id,tts_provider,tts_model,voice_key,image_quality,music_enabled,music_volume,music_default_mood,script_min_viral_score,script_max_retry,caption_style,hook_title_style,niche_hashtags,cta_mode,brand_name,brand_cta_text,brand_logo,logo_position,logo_size,logo_opacity,landing_link,link_position")
      .eq("id", id).maybeSingle();
    const c = data as ChannelRow | null;
    setCh(c);
    if (c?.production_paused) wasHaltedRef.current = true;
    if (c) {
      // Segarkan isian dari DB TANPA membuang perubahan yang belum disimpan: sebuah kotak hanya ditimpa
      // bila isinya MASIH SAMA dengan nilai tersimpan sebelumnya. Tanpa pagar ini, menyimpan satu kartu
      // akan menghapus ketikan tenant di kartu lain — penyegaran menyapu seluruh form.
      const before = formFrom(chRef.current), after = formFrom(c);
      const put = <T,>(set: Dispatch<SetStateAction<T>>, b: T, a: T) => set((cur) => (same(cur, b) ? a : cur));
      put(setName, before.name, after.name); put(setClang, before.clang, after.clang);
      put(setPrivacy, before.privacy, after.privacy); put(setAiDisc, before.aiDisc, after.aiDisc); put(setPool, before.pool, after.pool);
      put(setTargetYt, before.targetYt, after.targetYt); put(setYtAccountId, before.ytAccountId, after.ytAccountId);
      put(setDpreset, before.dpreset, after.dpreset);
      put(setLlmProv, before.llmProv, after.llmProv); put(setLlmModel, before.llmModel, after.llmModel);
      put(setTtsProv, before.ttsProv, after.ttsProv); put(setTtsModel, before.ttsModel, after.ttsModel);
      put(setVoiceKey, before.voiceKey, after.voiceKey); put(setImgModel, before.imgModel, after.imgModel);
      put(setLlmAcct, before.llmAcct, after.llmAcct); put(setTtsAcct, before.ttsAcct, after.ttsAcct);
      put(setVisualAcct, before.visualAcct, after.visualAcct); put(setImgQuality, before.imgQuality, after.imgQuality);
      put(setMusicOn, before.musicOn, after.musicOn); put(setMusicVol, before.musicVol, after.musicVol);
      put(setMusicMood, before.musicMood, after.musicMood);
      put(setMinScore, before.minScore, after.minScore); put(setMaxRetry, before.maxRetry, after.maxRetry);
      put(setCap, before.cap, after.cap); put(setHook, before.hook, after.hook); put(setTags, before.tags, after.tags);
      put(setCtaMode, before.ctaMode, after.ctaMode); put(setBrandName, before.brandName, after.brandName);
      put(setCtaText, before.ctaText, after.ctaText); put(setBrandLogo, before.brandLogo, after.brandLogo);
      put(setLogoPos, before.logoPos, after.logoPos); put(setLogoSize, before.logoSize, after.logoSize);
      put(setLogoOpacity, before.logoOpacity, after.logoOpacity);
      put(setLandingLink, before.landingLink, after.landingLink); put(setLinkPos, before.linkPos, after.linkPos);
      setSlots(c.publish_slots ?? []);   // jadwal punya tombolnya sendiri (tambah/hapus langsung) — bukan form
    }
    chRef.current = c;
    // F2-03: katalog (ai_models/tts_profiles/voice_catalog — RLS read). Voice = CHANNEL (§10.B FINAL); tanpa pre-fill niche.
    // Penyedia AKTIF dimuat DULU: opsi model/TTS wajib disaring per vendor aktif (mesin get_providers() hanya
    // kenal penyedia aktif — model dari vendor yang admin matikan TIDAK BOLEH bisa dipilih; mandat butir-3 2026-07-06).
    const { data: aps } = await supabase.from("ai_providers").select("provider_key,display_name,auth_type,key_group").eq("is_active", true);
    const activeProv = new Set(((aps ?? []) as { provider_key: string }[]).map((p) => p.provider_key));
    // 1a/1b: sertakan tier + harga (petunjuk budget di pill) & urutkan sort_order (kurasi admin) lalu nama.
    const { data: amRaw } = await supabase.from("ai_models").select("model_key,provider_key,component,display_name,quality_tier,pricing,sort_order,default_params").eq("is_active", true).order("sort_order").order("display_name");
    const am = ((amRaw ?? []) as (ModelOpt & { component: string })[]).filter((m) => activeProv.has(m.provider_key));
    const { data: svRaw } = await supabase.from("catalog_valid_values").select("field,value,label").like("field", "pricing_unit:%");
    setSatuanHarga((svRaw ?? []) as { field: string; value: string; label: string }[]);
    // [B6] F3: peta render_mode per-preset (utk gating preset⇄model video di titik input).
    const { data: dps } = await supabase.from("duration_presets").select("seconds,render_mode").eq("is_active", true);
    setPresetModes(Object.fromEntries(((dps ?? []) as { seconds: number; render_mode: string | null }[]).map((p) => [p.seconds, p.render_mode ?? "image_seq"])));
    setLlmOpts(am.filter((m) => m.component === "llm"));
    const imgList = am.filter((m) => m.component === "image" || m.component === "video");
    setImgOpts(imgList);
    // visualProv = penyedia dari model visual tersimpan (visual_mode = ai_image:/ai_video:<model>)
    const curVm = c?.visual_mode ?? "";
    const curImgModel = curVm.startsWith("ai_image:") || curVm.startsWith("ai_video:") ? curVm.slice(9) : "";
    setVisualProv(imgList.find((m) => m.model_key === curImgModel)?.provider_key ?? "");
    setTtsModelOpts(am.filter((m) => m.component === "tts"));
    const { data: tp } = await supabase.from("tts_profiles").select("provider_key,display_name").eq("is_active", true);
    setTtsOpts(((tp ?? []) as { provider_key: string; display_name: string }[]).filter((p) => activeProv.has(p.provider_key)));
    const { data: vc } = await supabase.from("voice_catalog").select("voice_key,provider_key,display_name,gender,preview_url,locale,language").eq("is_active", true).order("sort_order");
    setVoiceAll((vc ?? []) as VoiceOpt[]);
    // penyedia: display_name (label pill) + auth_type (gratis 'none' → tak butuh kunci, mis. edge_tts).
    setProvMap(Object.fromEntries(((aps ?? []) as { provider_key: string; display_name: string; auth_type: string; key_group: string | null }[]).map((p) => [p.provider_key, { name: p.display_name, auth: p.auth_type, kg: p.key_group || p.provider_key }])));
    // Akun AI tenant (untuk pemilih akun per-elemen; baca-balik tak perlu di sini — cukup id/status/vendor).
    try { const ra = await fetch("/api/credentials/ai"); if (ra.ok) { const ja = await ra.json(); setAiAccts((ja.accounts || []).map((a: { id: string; provider_key: string; key_group: string; label: string; status: string }) => ({ id: a.id, provider_key: a.provider_key, key_group: a.key_group, label: a.label, status: a.status }))); } } catch { /* non-fatal */ }
    // Kunci AI = POOL tenant-wide (Page Credential /integrations). Tidak dibaca per-channel di sini.
    // Koneksi YouTube (pool) untuk pemilih di kartu identitas.
    try { const ry = await fetch("/api/youtube/status"); if (ry.ok) { const jy = await ry.json(); setYtAccounts(jy.accounts || []); } } catch { /* non-fatal */ }
    // F2-07: status efektif → subscription + readiness (RPC tenant-scoped F2-fondasi).
    const { data: cfg } = await supabase.from("tenant_configs").select("plan_type,subscription_status,viral_score_weights").maybeSingle();
    // Kurs USD→IDR utk tampilan harga model = app_config (BUKAN tenant_configs — kolomnya memang di sana).
    try {
      const { data: fx } = await supabase.from("app_config").select("value").eq("key", "usd_idr_rate").maybeSingle();
      setUsdIdr(Number((fx as { value?: number } | null)?.value) || 0);
    } catch { /* fail-soft: tooltip pakai USD */ }
    // Batas usang kartu hasil uji — app_config (admin-editable, fail-soft ke 24 jam).
    try {
      const { data: ttl } = await supabase.from("app_config").select("value").eq("key", "test_result_ttl_hours").maybeSingle();
      const h = Number((ttl as { value?: number } | null)?.value);
      if (Number.isFinite(h) && h > 0) setTestTtlHours(h);
    } catch { /* fail-soft */ }
    setSub((cfg as { subscription_status?: string } | null)?.subscription_status ?? null);
    { const w = (cfg as { viral_score_weights?: LearnedWeights } | null)?.viral_score_weights; setChLearned(w && w.weights ? w : null); }
    try {
      const { data: rdd } = await supabase.rpc("channel_readiness", { p_channel_id: id });
      if (rdd) {
        const _baru = rdd as { ready: boolean; missing: string[]; reasons?: Alasan[] };
        // Kelengkapan bisa berubah lewat BANYAK pintu (kartu Naskah · Suara · Visual · Pengaturan
        // channel · jadwal · koneksi YouTube). `load()` dipanggil sesudah SEMUA jalur simpan, jadi
        // satu pemeriksaan di sini mustahil melewatkan pintu mana pun — enam salinan di tiap tombol
        // pasti melenceng. Nol kueri tambahan: `rd` memang sudah dimuat di sini.
        if (rdRef.current?.ready === false && _baru.ready) setPulihMsg(true);
        rdRef.current = { ready: _baru.ready };
        setRd(_baru);
      }; } catch { /* non-fatal */ }
    // F2-13b: insight per-channel (channel_insights by channel_id) + runs per-channel (production_runs).
    const { data: ci } = await supabase.from("channel_insights")
      .select("compliance,performance_grade,videos_analyzed,niche_weights,top_hooks,avoid_patterns,content_type_perf,top_topics,computed_at")
      .eq("channel_id", id).order("computed_at", { ascending: false }).limit(1).maybeSingle();
    if (ci) {
      setChCmp(((ci as { compliance?: Compliance }).compliance) ?? null);
      setChIns(ci as unknown as Insights);
    } else { setChCmp(null); setChIns(null); }
    // Analytics per-channel (all-time, std 0098): Video terbit=videos.published · Views/Engagement=video_analytics latest-per-video.
    try {
      const { data: ca } = await supabase.rpc("get_channel_analytics", { p_channel_id: id });
      const a = (Array.isArray(ca) ? ca[0] : ca) as { published_videos: number; total_views: number; avg_engagement: number | null } | null;
      setChAnalytics(a ?? null);
      setTotalVids(a?.published_videos ?? 0);
    } catch { setChAnalytics(null); setTotalVids(0); }
    // KPI tab Analytics = COUNT PENUH per status (chRuns ter-limit 60 → tak akurat utk total).
    const cntRun = async (st?: string[]) => {
      let qb = supabase.from("production_runs").select("id", { count: "exact", head: true }).eq("channel_id", id);
      if (st) qb = qb.in("status", st);
      const { count } = await qb; return count ?? 0;
    };
    const [rTot, rOk, rFail, rRev] = await Promise.all([cntRun(), cntRun(["success"]), cntRun(["failed"]), cntRun(["qc_failed", "ready_with_issues"])]);
    setChRunStats({ total: rTot, success: rOk, failed: rFail, review: rRev });
    // [§8f/15-Agu] Golongan CADANGAN dari kegagalan TERAKHIR — dipakai HANYA bila kolom rem kosong.
    // Sumbernya sama dengan yang dibaca rem darurat di mesin (`production_runs`), jadi layar & mesin
    // tetap membaca dunia yang sama (§3 SSOT: nol jalur yang bercerita sendiri).
    try {
      const { data: lastFail } = await supabase.from("production_runs")
        .select("error_class").eq("channel_id", id).in("status", ["failed", "qc_failed"])
        .order("created_at", { ascending: false }).limit(1).maybeSingle();
      setKelasCadangan(((lastFail as { error_class?: string | null } | null)?.error_class) || null);
    } catch { setKelasCadangan(null); }
    const tier = (cfg as { plan_type?: string } | null)?.plan_type ?? "starter";
    // Entitlement katalog publik per-tier: CONFIG-DRIVEN dari plan_limits.full_niche_catalog (0124) — no-hardcode.
    const { data: plRow } = await supabase.from("plan_limits").select("full_niche_catalog").eq("plan_type", tier).maybeSingle();
    const fullCatalog = Boolean((plRow as { full_niche_catalog?: boolean } | null)?.full_niche_catalog);
    const { data: frows } = await supabase.from("fonts").select("name,file_url,ass_scale").eq("is_active", true).order("name");
    setFontOpts(((frows ?? []) as { name: string; file_url: string | null; ass_scale: number | string | null }[])
      .filter((f) => f.name).map((f) => ({ name: f.name, file_url: f.file_url ?? "", ass_scale: Number(f.ass_scale) || 0.58 })));
    const { data: nrows } = await supabase.from("niches").select("niche_id,name,is_base,access_type,exclusive_to,default_hashtags").eq("is_active", true);
    const me = user?.id ?? "";
    const entitledN = (nrows ?? []).filter((n: { access_type: string; is_base: boolean; exclusive_to: string | null }) =>
      n.exclusive_to === me || (n.access_type === "public" && (fullCatalog || n.is_base)));
    setNicheOpts(entitledN.map((n: { niche_id: string; name: string }) => ({ id: n.niche_id, name: n.name })));
    setNicheDefaults(Object.fromEntries(entitledN.map((n: { niche_id: string; default_hashtags: string[] | null }) => [n.niche_id, Array.isArray(n.default_hashtags) ? n.default_hashtags : []])));
    setLoading(false);
  }, [supabase, id]);

  useEffect(() => { load(); }, [load]);

  // [B11] Batch 1.7 — kembali dari consent Google (ret=/channels/[id]): tampilkan hasil + tab settings.
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const r = sp.get("youtube");
    if (!r) return;
    const chName = sp.get("channel") || "";
    window.history.replaceState({}, "", `/channels/${id}`);
    setTab("settings");
    if (r === "connected") setYtFlash({ kind: "connected", text: chName });
    else if (r === "already") setYtFlash({ kind: "already", text: chName });
    else setYtFlash({ kind: "error", text: sp.get("reason") || "unknown" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // [B11] Hubungkan channel YouTube LAIN langsung dari sini (tanpa pindah menu) — balik ke halaman ini.
  async function connectAnotherYt() {
    setYtConnBusy(true); setErr(null);
    try {
      const r = await fetch("/api/youtube/connect", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ label: "", ret: `/channels/${id}` }) });
      const j = await r.json();
      if (r.ok && j.authorize_url) { window.location.href = j.authorize_url; return; }
      setYtConnBusy(false); setErr(j.error || "Gagal memulai koneksi.");
    } catch { setYtConnBusy(false); setErr(msg("server_unreachable")); }
  }

  async function save() {
    setErr(null); setSaved(false); setNicheMsg(null); setBusy(true);
    // Tombol "Simpan niche" dilebur ke tombol ini (owner 2026-07-27). Niche tetap WAJIB lewat gerbang
    // server set_channel_niche (cek hak paket), jadi ia jalan lebih dulu — dan HANYA bila benar-benar
    // berubah, supaya sekadar ganti nama channel tidak ikut ditolak gerbang itu. Pesan hasilnya tetap
    // di tempat lama (nicheMsg, di bawah daftar niche).
    if (pool.length > 0 && JSON.stringify(pool) !== JSON.stringify(poolOf(ch))) {
      // Mode disimpulkan dari jumlah: 1 niche = fixed, >1 = random (otomatis). Niche utama = pool[0].
      const mode = pool.length > 1 ? "random" : "fixed";
      const { error: nErr } = await supabase.rpc("set_channel_niche", { p_channel_id: id, p_niche: pool[0], p_niche_mode: mode, p_niche_pool: pool });
      if (nErr) {
        setBusy(false);
        setNicheMsg(nErr.message.includes("entitlement") ? "Niche itu di luar paket Anda" : `Gagal: ${nErr.message}`);
        return;
      }
      setNicheMsg(msg("niche_saved"));
    }
    const { error } = await supabase.from("channels").update({
      channel_name: name.trim() || null, content_language: clang, publish_privacy: privacy, ai_disclosure: aiDisc,
      youtube_account_id: ytAccountId || null, platform_channel_id: targetYt.trim() || null,
    }).eq("id", id);
    setBusy(false);
    // [B11] pagar DB ux_channels_tenant_target: target sudah dipakai channel lain → pesan manusiawi.
    if (error) { setErr(error.message.includes("ux_channels_tenant_target") ? "__dup_target__" : error.message); return; }
    setSaved(true); load();
  }

  // ── "Belum disimpan" per kartu ────────────────────────────────────────────────────────────────────
  // Nilai di layar dibandingkan dengan nilai tersimpan (formFrom = sumber yang sama dgn pengisi form),
  // jadi mustahil keduanya melenceng. Tombol Simpan hidup HANYA bila kartunya benar-benar berubah.
  const f0 = formFrom(ch);
  const chg = (...pasangan: [unknown, unknown][]) => pasangan.some(([kini, tersimpan]) => !sameForm(kini, tersimpan));
  const dirty = {
    ident: chg([name, f0.name], [clang, f0.clang], [privacy, f0.privacy], [aiDisc, f0.aiDisc], [targetYt, f0.targetYt], [ytAccountId, f0.ytAccountId], [pool, f0.pool]),
    preset: chg([dpreset, f0.dpreset]),
    llm: chg([llmProv, f0.llmProv], [llmModel, f0.llmModel], [llmAcct, f0.llmAcct]),
    tts: chg([ttsProv, f0.ttsProv], [ttsModel, f0.ttsModel], [voiceKey, f0.voiceKey], [ttsAcct, f0.ttsAcct]),
    visual: chg([imgModel, f0.imgModel], [imgQuality, f0.imgQuality], [visualAcct, f0.visualAcct]),
    cap: chg([cap, f0.cap]),
    hook: chg([hook, f0.hook]),
    tags: chg([hashtagsOf(tags), hashtagsOf(f0.tags)]),
    brand: chg([ctaMode, f0.ctaMode], [brandName, f0.brandName], [ctaText, f0.ctaText], [brandLogo, f0.brandLogo],
      [logoPos, f0.logoPos], [logoSize, f0.logoSize], [logoOpacity, f0.logoOpacity], [landingLink, f0.landingLink], [linkPos, f0.linkPos]),
    ops: chg([musicOn, f0.musicOn], [musicVol, f0.musicVol], [musicMood, f0.musicMood], [minScore, f0.minScore], [maxRetry, f0.maxRetry]),
  };
  const adaPerubahan = Object.values(dirty).some(Boolean);
  // Peringatan tutup/muat-ulang tab saat masih ada perubahan belum disimpan. (Catatan jujur: berpindah
  // lewat menu di dalam aplikasi TIDAK bisa dicegat browser — di situ penjaganya adalah tombol biru +
  // penanda "Belum disimpan", plus pagar anti-timpa di load().)
  useEffect(() => {
    if (!adaPerubahan) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [adaPerubahan]);
  // Konfirmasi sukses hilang sendiri setelah 5 dtk. Pesan GAGAL & pesan ber-PETUNJUK ("LANGKAH BERIKUT")
  // sengaja MENETAP — daftar putih eksplisit, bukan tebak-tebakan kata, supaya tak ada pesan penting hilang.
  useEffect(() => {
    // Dulu daftar TEKS; sejak pesan jadi KODE (11-Sep) ia wajib memuat kodenya — kalau tidak,
    // konfirmasi sukses tak pernah hilang dari layar.
    const SINGKAT = new Set(["Tersimpan", msg("niche_saved"), msg("duration_saved")]);
    const t: ReturnType<typeof setTimeout>[] = [];
    const bersihkan = <T,>(nilai: T | null, cocok: (v: T) => boolean, clear: () => void) => {
      if (nilai != null && cocok(nilai)) t.push(setTimeout(clear, 5000));
    };
    if (saved) t.push(setTimeout(() => setSaved(false), 5000));
    bersihkan(nicheMsg, (m) => SINGKAT.has(m), () => setNicheMsg(null));
    bersihkan(presetMsg, (m) => SINGKAT.has(m), () => setPresetMsg(null));
    bersihkan(brandMsg, (m) => SINGKAT.has(m), () => setBrandMsg(null));
    bersihkan(hookMsg, (m) => SINGKAT.has(m), () => setHookMsg(null));
    bersihkan(br2Msg, (m) => SINGKAT.has(m), () => setBr2Msg(null));
    bersihkan(opsMsg, (m) => SINGKAT.has(m), () => setOpsMsg(null));
    bersihkan(hashMsg, (m) => SINGKAT.has(m), () => setHashMsg(null));
    bersihkan(aiMsg, (m) => m.ok && SINGKAT.has(m.text), () => setAiMsg(null));
    return () => t.forEach(clearTimeout);
  }, [saved, nicheMsg, presetMsg, brandMsg, hookMsg, br2Msg, opsMsg, hashMsg, aiMsg]);
  // Batalkan perubahan = kembalikan isian kartu ke nilai tersimpan + bersihkan pesan kartu itu.
  const undo = {
    ident: () => { setName(f0.name); setClang(f0.clang); setPrivacy(f0.privacy); setAiDisc(f0.aiDisc); setTargetYt(f0.targetYt); setYtAccountId(f0.ytAccountId); setPool(f0.pool); setErr(null); setNicheMsg(null); setSaved(false); },
    preset: () => { setDpreset(f0.dpreset); setPresetMsg(null); },
    llm: () => { setLlmProv(f0.llmProv); setLlmModel(f0.llmModel); setLlmAcct(f0.llmAcct); setAiMsg(null); },
    tts: () => { setTtsProv(f0.ttsProv); setTtsModel(f0.ttsModel); setVoiceKey(f0.voiceKey); setTtsAcct(f0.ttsAcct); setAiMsg(null); },
    visual: () => { setImgModel(f0.imgModel); setImgQuality(f0.imgQuality); setVisualAcct(f0.visualAcct); setAiMsg(null);
      setVisualProv(imgOpts.find((m) => m.model_key === f0.imgModel)?.provider_key ?? ""); },
    cap: () => { setCap(f0.cap); setBrandMsg(null); },
    hook: () => { setHook(f0.hook); setHookMsg(null); },
    tags: () => { setTags(f0.tags); setHashMsg(null); },
    brand: () => { setCtaMode(f0.ctaMode); setBrandName(f0.brandName); setCtaText(f0.ctaText); setBrandLogo(f0.brandLogo);
      setLogoPos(f0.logoPos); setLogoSize(f0.logoSize); setLogoOpacity(f0.logoOpacity); setLandingLink(f0.landingLink); setLinkPos(f0.linkPos); setBr2Msg(null); },
    ops: () => { setMusicOn(f0.musicOn); setMusicVol(f0.musicVol); setMusicMood(f0.musicMood); setMinScore(f0.minScore); setMaxRetry(f0.maxRetry); setOpsMsg(null); },
  };
  // Baris simpan SERAGAM semua kartu: pesan (kiri) · [Batalkan perubahan] · [Simpan] rata kanan.
  // Tombol Simpan mati HANYA karena dua sebab: belum ada perubahan, atau sedang menyimpan. TIDAK PERNAH
  // mati karena isian dianggap kurang — validasi muncul setelah diklik, agar tenant tak menekan tombol
  // mati tanpa tahu sebabnya. Bukan komponen (fungsi biasa) supaya React tidak me-remount tiap ketikan.
  const saveBar = (p: { ubah: boolean; sibuk: boolean; simpan: () => void; batal: () => void; pesan?: React.ReactNode }) => (
    <div className="save-bar">
      <span className="muted">{p.pesan}</span>
      {p.ubah && <button className="btn btn-ghost" disabled={p.sibuk} onClick={p.batal}><Bi id="Batalkan perubahan" en="Discard changes" /></button>}
      <button className="btn btn-default" disabled={p.sibuk || !p.ubah} onClick={p.simpan}>{p.sibuk ? <Loader2 size={15} className="spin" /> : <Bi id="Simpan" en="Save" />}</button>
    </div>
  );
  // Penanda di judul kartu — supaya tenant yang sudah menggulung jauh tahu ada yang tertinggal.
  const tanda = (ubah: boolean) => ubah
    ? <span className="badge" style={{ fontSize: "0.625rem", color: "var(--warning,#b45309)", fontWeight: 600 }}><Bi id="Belum disimpan" en="Unsaved" /></span>
    : null;

  if (loading) return <div className="muted" style={{ padding: "3rem", textAlign: "center" }}><Bi id="Memuat channel…" en="Loading channel…" /></div>;
  if (!ch) return (
    <Placeholder icon={<BarChart3 size={32} />} idT="Channel tidak ditemukan atau bukan milik Anda." enT="Channel not found or not yours." href="/channels" ctaId="Kembali ke Channels" ctaEn="Back to Channels" />
  );

  const name0 = ch.channel_name || "Channel";
  const eff = effectiveStatus(ch, sub, rd);

  return (
    <>
      <div className="cd-header">
        <span className="cd-logo-lg" style={{ background: colorFor(ch.id) }}>{initials(name0)}</span>
        <div className="cd-h-meta">
          <h1>{name0} <span className={`badge ${TONE[eff.tone]}`} style={{ fontSize: "var(--text-xs)" }}><span className="dot" /><Bi id={eff.label_id} en={eff.label_en} /></span>
            {/* [D1] help kontekstual → panduan Pengaturan Channel A–Z */}
            <HelpDot locationKey="channel-detail" />
          </h1>
          {ch.platform_channel_id
            ? <a href={`https://youtube.com/channel/${ch.platform_channel_id}`} target="_blank" rel="noopener noreferrer" className="cd-yt-link"><span className="yt" /> youtube.com/channel/{ch.platform_channel_id} <ExternalLink size={13} /></a>
            : <span className="cd-yt-link muted"><span className="yt" /> <Bi id="YouTube belum terhubung" en="YouTube not connected" /></span>}
          <div className="cd-kpi-strip">
            {/* Std 0098 (all-time): Video terbit=videos.published · Views/Engagement=video_analytics latest-per-video (video MesinViral). Subscribers=channels.subscriber_count. RPC get_channel_analytics. */}
            <div className="item"><div className="v">{totalVids != null ? totalVids.toLocaleString("id-ID") : "—"}</div><div className="l"><Bi id="Video terbit" en="Published" /></div></div>
            <div className="item"><div className="v">{ch.subscriber_count != null ? ch.subscriber_count.toLocaleString("id-ID") : "—"}</div><div className="l">Subscribers</div></div>
            <div className="item" title="Akumulasi views video yang diproduksi MesinViral (per sinkronisasi terakhir). Total channel penuh → YouTube Studio."><div className="v">{chAnalytics?.total_views != null ? chAnalytics.total_views.toLocaleString("id-ID") : "—"}</div><div className="l"><Bi id="Total Views" en="Total Views" /></div></div>
            <div className="item" title="(like+komentar)/views video MesinViral, per sinkronisasi terakhir."><div className="v">{chAnalytics?.avg_engagement != null ? `${chAnalytics.avg_engagement}%` : "—"}</div><div className="l"><Bi id="Avg engagement" en="Avg engagement" /></div></div>
          </div>
        </div>
        <div style={{ display: "flex", gap: "0.5rem" }}>
          {/* Tombol YouTube Studio dipindah ke tab Analytics (F2-13b) — tak lagi di header (buang duplikat). */}
          {/* F2-07: pause/play (is_active). Play ter-gate readiness. Sembunyikan saat halted/sub (pakai aksi di banner). */}
          {!ch.production_paused && subIsProducing(sub) && (
            ch.is_active
              ? <button className="btn btn-secondary" disabled={busy} onClick={askPause}><Pause size={15} /> <Bi id="Jeda" en="Pause" /></button>
              : <button className="btn btn-secondary" disabled={busy} onClick={() => pausePlay(true)}><Play size={15} /> <Bi id="Aktifkan" en="Activate" /></button>
          )}
        </div>
        {testMsg && <div style={{ flexBasis: "100%", fontSize: "var(--text-xs)", color: "var(--text-secondary)", marginTop: ".5rem" }}><PesanGalat text={testMsg} /></div>}
      </div>

      {/* [B25] Keadaan "dihentikan sistem" punya panelnya sendiri: menjawab APA yang terjadi, APAKAH
          pulih sendiri, dan APA langkah tenant — per KELAS error, tidak pernah per nama penyedia.
          Menggantikan banner generik yang dulu hanya menampilkan kalimat mentah + anjuran menebak. */}
      {eff.key === "halted" && (
        <PemulihanChannel
          channelId={id}
          kelas={ch.production_paused_class || kelasCadangan}
          alasan={ch.production_paused_reason}
          sejak={ch.production_paused_at}
          bisaUji={!ujiTerkunci}
          bolehPulihkan={subIsProducing(sub)}
          sedangProses={busy}
          onPulihkan={pulihkanProduksi}
        />
      )}

      {/* F2-07/F1-09: banner status efektif — tenant well-informed (alasan + rekomendasi + aksi pemulihan) */}
      {eff.key !== "active" && eff.key !== "halted" && (
        <div className="card card-pad" style={{ marginBottom: "1rem", borderLeft: `3px solid var(--${eff.tone === "stop" ? "danger" : eff.tone === "warn" ? "warning" : "border"}, #f59e0b)` }}>
          <div style={{ display: "flex", alignItems: "flex-start", gap: "0.625rem" }}>
            <AlertTriangle size={18} style={{ color: `var(--${eff.tone === "stop" ? "danger" : "warning"}, #f59e0b)`, flexShrink: 0, marginTop: 2 }} />
            <div style={{ flex: 1 }}>
              <strong style={{ fontSize: "var(--text-sm)" }}><Bi id={`Status: ${eff.label_id}`} en={`Status: ${eff.label_en}`} /></strong>
              {eff.reason && <div style={{ fontSize: "var(--text-sm)", color: "var(--text-secondary)", marginTop: "0.25rem" }}>{eff.reason}</div>}
              {eff.reco_id && <div className="muted" style={{ fontSize: "var(--text-xs)", marginTop: "0.35rem" }}><Bi id={eff.reco_id} en={eff.reco_en!} /></div>}
              {/* [11-Sep] Owner menyangka jeda WAJIB dibuka lewat uji — panel "Uji produksi" tetap
                  terpampang di atas layar dan nol kalimat menjelaskan bedanya. Untuk "belum lengkap"
                  produksi jalan SENDIRI begitu dilengkapi; hanya rem darurat yang menuntut uji. */}
              {eff.key === "incomplete" && (
                <div className="muted" style={{ fontSize: "var(--text-xs)", marginTop: "0.35rem" }}>
                  <Bi id="Begitu dilengkapi, produksi jalan sendiri — Anda tidak perlu menjalankan uji."
                      en="Once completed, production resumes on its own — no test run needed." />
                </div>
              )}
              <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.625rem", flexWrap: "wrap" }}>
                {eff.key === "incomplete" && <button className="btn btn-default btn-sm" onClick={() => setTab("settings")}><Settings size={14} /> <Bi id="Lengkapi konfigurasi" en="Complete config" /></button>}
                {eff.key === "paused" && <button className="btn btn-default btn-sm" disabled={busy} onClick={() => pausePlay(true)}><Play size={14} /> <Bi id="Aktifkan" en="Activate" /></button>}
                {/* [B25] Tombol "Pulihkan produksi" untuk keadaan halted PINDAH ke PemulihanChannel —
                    di sana ia berdiri bersama penjelasan sebabnya, bukan sendirian tanpa konteks.
                    Banner ini kini hanya melayani keadaan selain halted. */}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Uji produksi channel (reuse TestNichePanel): konfirmasi + progres live + hasil sopan + tautan YT Studio.
          runLabel & pesan hasil adaptif konteks (halted=pulihkan / aktif=pratinjau). onComplete → segarkan banner. */}
      {/* Kabar PEMULIHAN — ditaruh TEPAT DI ATAS panel uji, sebab di situlah mata tenant tertuju
          dan di situlah salah-sangka lahir: owner melihat tombol uji lalu mengira wajib menguji.
          Muncul HANYA saat keadaan berubah (tak-siap → siap); pesan yang muncul tiap muat halaman
          akan diabaikan, dan pesan yang diabaikan sama saja dengan tak ada pesan. */}
      {pulihMsg && (
        <div className="card card-pad" style={{ marginBottom: "1rem", borderLeft: "3px solid var(--success)" }}>
          <div style={{ display: "flex", alignItems: "flex-start", gap: "0.625rem" }}>
            <Check size={18} style={{ color: "var(--success)", flexShrink: 0, marginTop: 2 }} />
            <div style={{ flex: 1 }}>
              <strong style={{ fontSize: "var(--text-sm)" }}><Bi id="Channel sudah lengkap — produksi berjalan lagi" en="Channel is complete — production resumed" /></strong>
              <div style={{ fontSize: "var(--text-sm)", color: "var(--text-secondary)", marginTop: "0.25rem" }}>
                <Bi id="Mesin akan memproduksi video untuk channel ini secara otomatis — Anda tidak perlu menjalankan uji. Uji hanya diperlukan bila Anda ingin memeriksa hasil setelan baru lebih dulu."
                    en="The engine will produce videos for this channel automatically — no test run needed. Run a test only if you want to preview the new settings first." />
              </div>
              <button className="btn btn-ghost btn-sm" style={{ marginTop: "0.5rem" }} onClick={() => setPulihMsg(false)}>
                <Bi id="Mengerti" en="Got it" />
              </button>
            </div>
          </div>
        </div>
      )}

      <div style={{ marginBottom: "1rem" }}>
        <TestNichePanel
          getUrl={`/api/channels/${id}/test`}
          postUrl={`/api/channels/${id}/test`}
          title={<Bi id="Uji produksi channel" en="Channel production test" />}
          runLabel={eff.key === "halted" ? <Bi id="Jalankan uji & pulihkan" en="Run & recover" /> : <Bi id="Uji sekarang (privat)" en="Test now (private)" />}
          confirmMessage={<Bi id="Tindakan ini memproduksi 1 video uji (privat di YouTube) untuk memeriksa konfigurasi channel Anda. Bila mesin sedang memproduksi video lain, uji Anda akan mengantre lebih dulu. Lanjutkan?" en="This produces 1 test video (private on YouTube) to check your channel configuration. If the engine is already producing another video, your test will queue behind it. Continue?" />}
          renderResult={channelTestResult}
          onComplete={() => load()}
          onGate={(g) => setUjiTerkunci(g?.allowed === false)}
          hideRefresh
          hideSummary={isResultHidden}
        />
      </div>

      <div className="cd-tabs">
        {TABS.map(([k, idT, en]) => <button key={k} className={`cd-tab${tab === k ? " active" : ""}`} onClick={() => setTab(k)}><Bi id={idT} en={en} /></button>)}
      </div>

      {tab === "overview" && (
        <div style={{ display: "grid", gap: "1rem" }}>
          {/* Kesiapan channel — data NYATA dari RPC channel_readiness (rd) */}
          <div className="card card-pad">
            <h3 className="card-title" style={{ marginBottom: "0.75rem", display: "flex", alignItems: "center", gap: "0.5rem" }}>
              <ShieldCheck size={18} style={{ color: "var(--brand)" }} /> <Bi id="Kesiapan channel" en="Channel readiness" />
            </h3>
            {rd == null ? (
              <p className="muted" style={{ fontSize: "var(--text-sm)" }}><Bi id="Memeriksa kesiapan…" en="Checking readiness…" /></p>
            ) : (() => {
              // Checklist PENUH 🟢/🔴 (§2.3): tiap syarat tampil — hijau=lengkap, merah=kurang + link ke lokasi perbaikan.
              const has = (s: string) => rd.missing.some((m) => m.toLowerCase().includes(s));
              // Alasan per-slot (llm/tts/voice/visual) — kalimat yang BISA DIKERJAKAN tenant.
              // Tanpa ini tenant hanya melihat titik merah: itulah sebab 4 channel diam 4 hari (17-Agu).
              const alasanSlot = (slot: string) => (rd.reasons ?? []).filter((x) => x.slot === slot);
              // HELPER, bukan komponen baru (aturan owner: pakai pustaka yang ada). Kelas `.muted`
              // + peubah `--text-xs` = pustaka yang sudah dipakai seluruh layar ini.
              const alasanJsx = (slot: string) => alasanSlot(slot).map((x) => {
                const p = x.provider_name || x.provider || "penyedianya";
                return (<div key={`${x.slot}-${x.model}`} className="muted" style={{ fontSize: "var(--text-xs)", marginTop: "0.15rem" }}>
                  {x.code === "model_unavailable" || x.code === "voice_unavailable"
                    ? <Bi id={`Pilihan Anda "${x.model}" sudah tidak tersedia di ${p} — pilih penggantinya.`}
                          en={`Your choice "${x.model}" is no longer available at ${p} — pick a replacement.`} />
                    : <Bi id={`Pilihan Anda "${x.model}" tidak ada lagi di katalog — pilih penggantinya.`}
                          en={`Your choice "${x.model}" is no longer in the catalogue — pick a replacement.`} />}
                </div>);
              });
              // [11-Sep] LABEL KURANG YANG SUDAH DI TANGAN. 16 label `channel_missing` diringkas
              // jadi 7 baris di bawah ⇒ "karakter suara" kosong hanya tampil sebagai TITIK MERAH di
              // "Pengisi Suara (TTS)". `alasanJsx` tak menolong: `channel_blockers` hanya terisi bila
              // pilihan TERISI tapi tak sah — kasus "belum dipilih" nol alasan. Inilah sebab owner
              // butuh 6 hari menemukan yang kurang. Nol data baru: hanya memunculkan `rd.missing`.
              const kurangJsx = (kata: string) => {
                if (!kata) return null;
                const l = rd.missing.filter((m) => m.toLowerCase().includes(kata));
                if (!l.length) return null;
                return (<div className="muted" style={{ fontSize: "var(--text-xs)", marginTop: "0.15rem" }}>
                  <Bi id={`Belum dipilih/lengkap: ${l.join(", ")}`} en={`Missing: ${l.join(", ")}`} />
                </div>);
              };
              const REQS = [
                { id: "Niche", en: "Niche", bad: rd.missing.includes("niche"), kred: false, tab: "settings" as const, slot: "", kata: "niche" },
                { id: "Penulis Naskah (LLM)", en: "Script Writer (LLM)", bad: has("naskah"), kred: has("kunci naskah"), tab: "settings" as const, slot: "llm", kata: "naskah" },
                { id: "Pengisi Suara (TTS)", en: "Voice (TTS)", bad: has("suara"), kred: has("kunci suara"), tab: "settings" as const, slot: "tts", kata: "suara" },
                { id: "Pembuat Visual", en: "Visual generator", bad: has("visual"), kred: has("kunci visual"), tab: "settings" as const, slot: "visual", kata: "visual" },
                { id: "Jadwal tayang", en: "Publish schedule", bad: has("jadwal"), kred: false, tab: "schedule" as const, slot: "", kata: "jadwal" },
                { id: "Koneksi YouTube + target", en: "YouTube connection + target", bad: has("youtube"), kred: false, tab: "settings" as const, slot: "", kata: "youtube" },
                { id: "Telegram", en: "Telegram", bad: rd.missing.includes("Telegram"), kred: true, tab: "settings" as const, slot: "", kata: "telegram" },
              ];
              return (
                <>
                  <ul style={{ listStyle: "none", margin: "0 0 0.75rem", padding: 0 }}>
                    {REQS.map((r) => (
                      <li key={r.id} style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontSize: "var(--text-sm)", padding: "0.3rem 0" }}>
                        {r.bad ? <span style={{ width: 9, height: 9, borderRadius: "50%", background: "var(--danger,#ef4444)", flexShrink: 0 }} />
                               : <Check size={14} style={{ color: "var(--success)", flexShrink: 0 }} />}
                        <span style={{ flex: 1, color: r.bad ? "var(--text-primary)" : "var(--text-secondary)" }}>
                          <Bi id={r.id} en={r.en} />
                          {r.bad ? kurangJsx(r.kata) : null}
                          {r.bad && r.slot ? alasanJsx(r.slot) : null}
                        </span>
                        {r.bad && (r.kred
                          ? <Link href="/integrations" className="link" style={{ fontSize: "var(--text-xs)" }}><Bi id="Perbaiki →" en="Fix →" /></Link>
                          : <button className="link" style={{ fontSize: "var(--text-xs)", background: "none", border: "none", cursor: "pointer", padding: 0, color: "var(--brand)" }} onClick={() => setTab(r.tab)}><Bi id="Perbaiki →" en="Fix →" /></button>)}
                      </li>
                    ))}
                  </ul>
                  {/* Aktifkan DI DALAM kartu — ENABLED hanya saat semua 🟢 + langganan aktif + tak dihentikan */}
                  {subIsProducing(sub) && !ch.production_paused && (
                    ch.is_active
                      ? <span style={{ fontSize: "var(--text-sm)", color: "var(--success)", display: "inline-flex", alignItems: "center", gap: "0.4rem" }}><Check size={15} /> <Bi id="Channel aktif & berproduksi" en="Channel active & producing" /></span>
                      : <button className="btn btn-default btn-sm" disabled={busy || !rd.ready} onClick={() => pausePlay(true)} title={rd.ready ? "" : "Lengkapi semua syarat dulu"}><Play size={14} /> <Bi id="Aktifkan channel" en="Activate channel" /></button>
                  )}
                </>
              );
            })()}
          </div>
          {/* Ringkasan kinerja — KPI nyata di header; kinerja-mesin menyusul (F5-05/F2-13) */}
          <div className="card card-pad">
            <h3 className="card-title" style={{ marginBottom: "0.5rem", display: "flex", alignItems: "center", gap: "0.5rem" }}><Activity size={18} /> <Bi id="Ringkasan kinerja" en="Performance summary" /></h3>
            <p className="muted" style={{ fontSize: "var(--text-sm)", margin: 0 }}><Bi id="Statistik muncul setelah channel berproduksi. Detail per-channel ada di tab Analytics · Compliance · Wawasan." en="Stats appear once the channel produces. Per-channel detail lives in the Analytics · Compliance · Insights tabs." /></p>
          </div>
        </div>
      )}
      {tab === "runs" && <RunsTable channelId={id} />}
      {tab === "analytics" && (
        <div className="card card-pad">
          <h3 className="card-title" style={{ marginBottom: "0.75rem" }}><Bi id="Kinerja mesin — channel ini" en="Engine performance — this channel" /></h3>
          {(() => { const tot = chRunStats?.total ?? 0, ok = chRunStats?.success ?? 0, qc = chRunStats?.review ?? 0, fail = chRunStats?.failed ?? 0;
            return (<div className="cd-kpi-strip">
              <div className="item"><div className="v">{tot}</div><div className="l"><Bi id="Total run" en="Total runs" /></div></div>
              <div className="item"><div className="v">{tot ? Math.round((ok / tot) * 100) : 0}%</div><div className="l"><Bi id="Success rate" en="Success rate" /></div></div>
              {/* Statistik BUKU-BESAR run channel ini (Total = sukses + ber-catatan + gagal) — sumbernya
                  WAJIB tetap `production_runs` (lihat cntRun). Label "Perlu tinjau" dicabut 05-Agu:
                  8 dari 9 run ber-catatan QC tak punya pekerjaan apa pun di aplikasi (video privat di
                  YouTube Studio tenant) — memakai nama antrean di sini melahirkan lampu tugas palsu. */}
              <div className="item"><div className="v">{qc}</div><div className="l"><Bi id="Ada catatan QC" en="QC note" /></div></div>
              <div className="item"><div className="v">{fail}</div><div className="l"><Bi id="Gagal" en="Failed" /></div></div>
            </div>); })()}
          <p className="muted" style={{ fontSize: "var(--text-sm)", margin: "0.875rem 0 0.625rem" }}><Bi id="Metrik YouTube mentah (views/retensi/subscriber) ada di YouTube Studio — kami tak menduplikasinya (kpt 12)." en="Raw YouTube metrics (views/retention/subscribers) live in YouTube Studio — we don't duplicate them." /></p>
          {ch.platform_channel_id && <a className="btn btn-secondary btn-sm" style={{ color: "var(--yt)" }} href={`https://studio.youtube.com/channel/${ch.platform_channel_id}`} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} /> YouTube Studio</a>}
        </div>
      )}
      {tab === "compliance" && (
        <ComplianceView compliance={chCmp} loading={loading} hasRow={!!chCmp} showEdu={false} />
      )}
      {tab === "insights" && (
        <>
          {/* [B17-F0] Kurva Belajar per-channel — kartu paling atas (spec §2b penempatan 1) */}
          <LearningCurveCard channelId={id} scopeLabel={{ id: "channel ini", en: "this channel" }} />
          <InsightsView insights={chIns} loading={loading} scopeLabel={{ id: "channel ini", en: "this channel" }} learnedWeights={chLearned} />
        </>
      )}
      {tab === "schedule" && (
        <div className="card card-pad" style={{ maxWidth: 560 }}>
          <h3 className="card-title" style={{ marginBottom: "0.35rem" }}><Bi id="Jadwal publish — channel ini" en="Publish schedule — this channel" /></h3>
          <p className="muted" style={{ fontSize: "var(--text-sm)", marginBottom: "1rem" }}><Bi id="Jam publish harian (zona tenant). Bisa juga diatur di menu Jadwal (semua channel)." en="Daily publish times (tenant timezone). Also editable in the Schedule menu (all channels)." /></p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", marginBottom: "1rem" }}>
            {slots.length === 0 && <span className="muted" style={{ fontSize: "var(--text-sm)" }}><Bi id="Belum ada slot." en="No slots yet." /></span>}
            {slots.map((t) => (<span key={t} className="chip"><Clock size={12} /> {t} <span className="x" onClick={() => saveSlots(slots.filter((s) => s !== t))}><Trash2 size={12} /></span></span>))}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
            <input type="time" className="input" style={{ width: "fit-content" }} value={newSlot} onChange={(e) => setNewSlot(e.target.value)} />
            <button className="btn btn-secondary btn-sm" disabled={savingSlot || !newSlot} onClick={() => { if (newSlot) { saveSlots([...slots, newSlot]); setNewSlot(""); } }}><Plus size={14} /> <Bi id="Tambah slot" en="Add slot" /></button>
            {savingSlot && <Loader2 size={14} className="spin" />}
            {slotMsg && <span style={{ fontSize: "var(--text-xs)", color: pesanSukses(slotMsg) ? "var(--success)" : "var(--danger,#ef4444)" }}><PesanGalat text={slotMsg} /></span>}
          </div>
        </div>
      )}

      {tab === "settings" && (
        <>
        <div className="card card-pad" style={{ maxWidth: 560 }}>
          <h3 className="card-title" style={{ marginBottom: "1rem", display: "flex", alignItems: "center", gap: "0.5rem" }}><Bi id="Pengaturan channel" en="Channel settings" />{tanda(dirty.ident)}</h3>
          <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
            <div><label className="label"><Bi id="Nama channel" en="Channel name" /></label><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></div>
            <div><label className="label"><Bi id="Bahasa konten" en="Content language" /></label>
              <select className="input" value={clang} onChange={(e) => setClang(e.target.value)} style={{ width: "fit-content" }}>
                {LANGS.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
              </select>
              <div style={{ marginTop: "0.625rem", fontSize: "var(--text-xs)", color: "var(--text-muted)" }}><Bi id="Berlaku untuk video baru — video lama tidak diproduksi ulang." en="Applies to new videos only — existing videos aren't re-produced." /></div>
            </div>
            <div><label className="label"><Bi id="Privasi publish" en="Publish privacy" /></label>
              <select className="input" value={privacy} onChange={(e) => setPrivacy(e.target.value)} style={{ width: "fit-content" }}>
                {PRIVACY.map(([v, idT]) => <option key={v} value={v}>{idT}</option>)}
              </select>
            </div>
            {/* Penanda AI ke YouTube (`channels.ai_disclosure` → `containsSyntheticMedia`, aktif sejak
                14-Jun `d83149e`). Kolomnya ADA sejak lahir tapi tak pernah dipasang ke layar, jadi tak
                seorang pun bisa mengaturnya (temuan 02-Sep). Bawaan MENYALA: mematikannya pada channel
                berkonten realistis justru risiko sanksi — kalimat di bawah menyebutkannya apa adanya. */}
            <div className="fld-row" style={{ borderBottom: "none", padding: 0 }}>
              <div className="k"><Bi id="Beri tahu YouTube video dibuat dengan AI" en="Tell YouTube the video was made with AI" />
                <div className="sub"><Bi id="Wajib bila visualnya tampak nyata. Menurut YouTube, memberi tahu TIDAK mengurangi jangkauan maupun monetisasi — sebaliknya, tidak memberi tahu padahal wajib bisa berujung sanksi sampai dikeluarkan dari program monetisasi." en="Required when the visuals look realistic. Per YouTube, disclosing does NOT reduce reach or monetization — failing to disclose when required can lead to penalties, up to removal from the Partner Program." /></div>
              </div>
              <label className="switch"><input type="checkbox" checked={aiDisc} onChange={(e) => setAiDisc(e.target.checked)} /><span className="track" /><span className="thumb" /></label>
            </div>
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: "1rem" }}>
              <label className="label"><Bi id="Channel YouTube tujuan" en="Target YouTube channel" /></label>
              <div className="muted" style={{ fontSize: "var(--text-xs)", marginBottom: "0.6rem" }}><Bi id="Pilih channel YouTube tempat video channel ini terbit. Tidak perlu menyalin ID apa pun — cukup klik." en="Pick the YouTube channel this channel publishes to. No ID copying needed — just click." /></div>
              {/* [B11] Batch 1.7 — pesan hasil consent (connected/already/error) */}
              {ytFlash?.kind === "connected" && <div style={{ marginBottom: "0.5rem", fontSize: "var(--text-sm)", color: "var(--success)" }}><Check size={13} style={{ verticalAlign: "-2px" }} /> <Bi id={`Channel "${ytFlash.text}" tersambung — pilih di daftar di bawah lalu Simpan.`} en={`Channel "${ytFlash.text}" connected — select it below, then Save.`} /></div>}
              {ytFlash?.kind === "already" && <div style={{ marginBottom: "0.5rem", fontSize: "var(--text-sm)", color: "var(--success)" }}><Check size={13} style={{ verticalAlign: "-2px" }} /> <Bi id={`Channel "${ytFlash.text}" sudah pernah terhubung — koneksinya disegarkan (tidak dibuat ganda).`} en={`Channel "${ytFlash.text}" was already connected — refreshed (no duplicate).`} /></div>}
              {ytFlash?.kind === "error" && <div style={{ marginBottom: "0.5rem", fontSize: "var(--text-sm)", color: "var(--danger,#ef4444)" }}>{ytFlash.text === "channel_claimed" ? <Bi id="Channel YouTube ini sudah terdaftar pada akun MesinViral lain. Satu channel hanya boleh dipakai satu akun. Bila ini memang channel Anda, hubungi dukungan." en="This YouTube channel is already registered to another MesinViral account. One channel may only be used by one account. If this really is your channel, contact support." /> : ytFlash.text === "claim_check_failed" ? <Bi id="Pemeriksaan kepemilikan channel gagal — koneksi dibatalkan demi keamanan, coba lagi sebentar." en="Channel-ownership check failed — the connection was cancelled for safety, please try again shortly." /> : ytFlash.text === "identity_failed" ? <Bi id="Gagal membaca identitas channel dari Google — coba lagi." en="Could not read channel identity from Google — try again." /> : <Bi id={`Koneksi Google gagal (kode: ${ytFlash.text}) — coba lagi.`} en={`Google sign-in failed (code: ${ytFlash.text}) — try again.`} />}</div>}
              {/* Galeri koneksi (berwajah): terpakai channel lain = terkunci (cegatan redundant) */}
              <div style={{ display: "grid", gap: "0.5rem", marginBottom: "0.6rem" }}>
                {ytAccounts.length === 0 && <span className="muted" style={{ fontSize: "var(--text-xs)" }}><Bi id="Belum ada koneksi YouTube — hubungkan dengan tombol di bawah." en="No YouTube connection yet — connect with the button below." /></span>}
                {ytAccounts.map((a) => {
                  const others = (a.used_by || []).filter((u) => u.id !== id);
                  const lockedByOther = others.length > 0;
                  const sel = ytAccountId === a.id;
                  // Koneksi tanpa identitas (legacy pra-B11) TAK BISA dipilih — memilihnya = target NULL
                  // (bisa meng-NULL-kan target yang sudah benar). Wajib re-connect dulu.
                  const selectable = a.connected && !!a.yt_channel_id && !lockedByOther;
                  return (
                    <div key={a.id} role="radio" aria-checked={sel} aria-disabled={!selectable}
                      onClick={() => {
                        if (!selectable) return;
                        // Channel draft boleh melepas pilihan (klik ulang); channel aktif wajib punya koneksi.
                        if (sel && !ch?.is_active) { setYtAccountId(""); setTargetYt(""); return; }
                        setYtAccountId(a.id); setTargetYt(a.yt_channel_id || "");
                      }}
                      style={{ display: "flex", alignItems: "center", gap: "0.625rem", padding: "0.5rem 0.625rem",
                        border: `1px solid ${sel ? "var(--accent)" : "var(--border-subtle)"}`, borderRadius: "var(--r-md)",
                        background: sel ? "var(--accent-soft)" : "transparent",
                        opacity: selectable || sel ? 1 : 0.55, cursor: selectable ? "pointer" : "not-allowed" }}>
                      {a.yt_channel_thumb
                        ? <img src={a.yt_channel_thumb} alt="" style={{ width: 32, height: 32, borderRadius: "50%", objectFit: "cover", flex: "none" }} referrerPolicy="no-referrer" />
                        : <span style={{ width: 32, height: 32, borderRadius: "50%", background: "var(--surface-2)", display: "grid", placeItems: "center", color: "var(--text-muted)", flex: "none" }}><Video size={14} /></span>}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: "var(--text-sm)", fontWeight: 600, color: "var(--text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.yt_channel_title || a.label}</div>
                        <div className="muted" style={{ fontSize: "0.625rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}><code>{a.yt_channel_id || "—"}</code></div>
                      </div>
                      {sel ? <span className="badge badge-success" style={{ fontSize: "0.625rem", flex: "none" }}><Check size={11} /> <Bi id="Dipilih" en="Selected" /></span>
                        : lockedByOther ? <span className="badge badge-default" style={{ fontSize: "0.625rem", flex: "none" }} title={others.map((u) => u.channel_name).join(", ")}><Lock size={10} /> <Bi id={`Dipakai oleh ${others[0].channel_name}`} en={`Used by ${others[0].channel_name}`} /></span>
                        : !a.connected ? <span className="badge badge-default" style={{ fontSize: "0.625rem", flex: "none" }}><Bi id="Belum selesai connect" en="Connect unfinished" /></span>
                        : !a.yt_channel_id ? <span className="badge badge-default" style={{ fontSize: "0.625rem", flex: "none" }}><Bi id="Hubungkan ulang dulu (identitas belum terbaca)" en="Reconnect first (identity missing)" /></span>
                        : <span className="badge badge-default" style={{ fontSize: "0.625rem", flex: "none" }}><Bi id="Tersedia" en="Available" /></span>}
                    </div>
                  );
                })}
              </div>
              <button className="btn btn-secondary btn-sm" onClick={connectAnotherYt} disabled={ytConnBusy}>
                {ytConnBusy ? <Loader2 size={14} className="spin" /> : <><Plus size={13} /> <Bi id="Hubungkan channel YouTube lain" en="Connect another YouTube channel" /></>}
              </button>
              <div className="muted" style={{ fontSize: "var(--text-xs)", marginTop: "0.4rem" }}><Bi id="Anda akan diarahkan ke Google — pilih channel yang diinginkan di layar Google (satu izin per channel). ID tujuan terisi otomatis, tak bisa diubah manual." en="You'll be sent to Google — pick the channel on Google's screen (one consent per channel). The target ID is auto-filled and never manually edited." /></div>
            </div>
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: "1rem" }}>
              <label className="label"><Bi id="Niche channel" en="Channel niche" /></label>
              <div className="muted" style={{ fontSize: "var(--text-xs)", marginBottom: "0.6rem" }}>
                <Bi id="Pilih 1 niche → channel fokus 1 tema. Pilih lebih dari 1 → otomatis diacak antar tema terpilih." en="Pick 1 niche → single-theme channel. Pick more than 1 → auto-shuffled across selected themes." />
              </div>
              {/* Terpilih (chip, bisa dihapus) */}
              {pool.length > 0 && (
                <div className="chip-input" style={{ marginBottom: "0.5rem" }}>
                  {pool.map((pid) => (
                    <span key={pid} className="chip">{nicheOpts.find((o) => o.id === pid)?.name ?? pid}
                      <span className="x" onClick={() => setPool(pool.filter((x) => x !== pid))}><X size={12} /></span></span>
                  ))}
                </div>
              )}
              {/* Kotak cari (skala ratusan niche) */}
              <div style={{ position: "relative", marginBottom: "0.5rem" }}>
                <Search size={14} style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: "var(--text-muted)" }} />
                <input className="input" style={{ paddingLeft: 30 }} placeholder="Cari niche…" value={nicheSearch} onChange={(e) => setNicheSearch(e.target.value)} />
              </div>
              {/* Hasil ter-filter — niche yang tersedia utk tenant & belum dipilih */}
              <div className="radio-row" style={{ maxHeight: 180, overflowY: "auto" }}>
                {nicheOpts.filter((o) => !pool.includes(o.id) && o.name.toLowerCase().includes(nicheSearch.toLowerCase())).map((n) => (
                  <span key={n.id} className="radio-pill" onClick={() => { setPool([...pool, n.id]); setNicheSearch(""); }}><Plus size={11} /> {n.name}</span>
                ))}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", marginTop: "0.6rem" }}>
                <span className="badge">{pool.length > 1 ? <><Shuffle size={12} /> <Bi id="Acak" en="Random" /></> : <Bi id="Tetap (1 niche)" en="Fixed (1 niche)" />}</span>
              </div>
              <div className="muted" style={{ fontSize: "var(--text-xs)", marginTop: "0.4rem" }}>
                <Bi id="Hanya niche yang tersedia untuk paket Anda + niche khusus milik Anda." en="Only niches available to your plan + your own custom niches." />
                {" "}<Link href="/niches" className="link"><Bi id="Ajukan niche khusus →" en="Request custom niche →" /></Link>
              </div>
              {nicheMsg && <div style={{ fontSize: "var(--text-sm)", marginTop: "0.4rem", color: pesanSukses(nicheMsg) ? "var(--success)" : "var(--danger,#ef4444)" }}><PesanGalat text={nicheMsg} /></div>}
            </div>
            {err && <div style={{ color: "var(--danger, #ef4444)", fontSize: "var(--text-sm)" }}>{err === "__dup_target__" ? <Bi id="Channel YouTube ini sudah dipakai channel lain — satu channel YouTube hanya untuk satu channel MesinViral." en="This YouTube channel is already used by another channel — one YouTube channel maps to one MesinViral channel." /> : <PesanGalat text={err} />}</div>}
          </div>
          {saveBar({ ubah: dirty.ident, sibuk: busy, simpan: save, batal: undo.ident,
            pesan: saved ? <span style={{ color: "var(--success)" }}><Check size={13} style={{ verticalAlign: "-2px" }} /> <Bi id="Tersimpan" en="Saved" /></span> : null })}
        </div>

        <div className="card card-pad" style={{ marginTop: "1rem" }}>
          <h3 className="card-title" style={{ marginBottom: "0.35rem", display: "flex", alignItems: "center", gap: "0.5rem" }}><Bi id="Durasi & segmentasi konten" en="Duration & content segmentation" />{tanda(dirty.preset)}</h3>
          <p className="muted" style={{ fontSize: "var(--text-sm)", marginBottom: "1rem" }}>
            <Bi id="Pilih durasi video untuk channel ini. Makin panjang, makin banyak bagian cerita. Tabel di bawah menjelaskan tiap pilihan." en="Pick this channel's video duration. Longer durations add more story parts. The table below explains each option." />
          </p>
          <PresetTables selectable selectedSeconds={dpreset} onSelect={setDpreset} />
          {saveBar({ ubah: dirty.preset, sibuk: savingPreset, simpan: savePreset, batal: undo.preset,
            pesan: presetMsg ? <span style={{ color: pesanSukses(presetMsg) ? "var(--success)" : "var(--danger, #ef4444)" }}><PesanGalat text={presetMsg} /></span> : null })}
        </div>

        {/* Catatan kunci → Kredensial (pindah dari sini ke Page Credential, tenant-wide) */}
        <div className="tip" style={{ maxWidth: 560, marginTop: "1rem", fontSize: "var(--text-xs)", display: "flex", gap: 6, alignItems: "flex-start" }}>
          <Info size={14} style={{ flexShrink: 0, marginTop: 1 }} />
          <span><Bi id="Pilih penyedia & model AI di tiap kartu di bawah. Kunci API diisi SEKALI di " en="Pick the AI provider & model in each card below. API keys are set ONCE in " /><Link href="/integrations" className="link"><Bi id="Kredensial & Koneksi" en="Credentials & Connections" /></Link><Bi id=" (berlaku untuk semua channel)." en=" (applies to all channels)." /></span>
        </div>

        {/* CARD: Penulis Naskah (LLM) */}
        <div className="card card-pad" style={{ marginTop: "1rem", maxWidth: 560 }}>
          <h3 className="card-title" style={{ marginBottom: "0.2rem", display: "flex", alignItems: "center", gap: 6 }}><PenLine size={15} /> <Bi id="Penulis Naskah (LLM)" en="Script Writer (LLM)" />{tanda(dirty.llm)}</h3>
          <p className="muted" style={{ fontSize: "var(--text-xs)", marginBottom: "0.6rem" }}><Bi id="AI yang menulis cerita & narasi video. Makin pintar = naskah makin bagus." en="AI that writes your video's story & narration. Smarter = better script." /></p>
          <div className="fld-row"><div className="k"><Bi id="Penyedia" en="Provider" /></div>
            <div className="radio-row">{[...new Set(llmOpts.map((m) => m.provider_key))].map((pk) => <span key={pk} className={`radio-pill${llmProv === pk ? " sel" : ""}`} onClick={() => { setLlmProv(pk); setLlmModel(""); setLlmAcct(""); }}>{provMap[pk]?.name ?? pk}</span>)}</div></div>
          {llmProv && (
            <div className="fld-row"><div className="k"><Bi id="Model" en="Model" /></div>
              <div className="radio-row">{pilMati(llmModel, llmOpts.filter((m) => m.provider_key === llmProv))}{llmOpts.filter((m) => m.provider_key === llmProv).map((m) => <span key={m.model_key} title={priceTitle(m, "llm")} className={`radio-pill${llmModel === m.model_key ? " sel" : ""}`} onClick={() => setLlmModel(m.model_key)}>{m.display_name}<ModelBadges m={m} /></span>)}</div></div>
          )}
          {acctPicker(llmProv, llmAcct, setLlmAcct)}
          {saveBar({ ubah: dirty.llm, sibuk: savingAi === "llm", simpan: saveLlm, batal: undo.llm,
            pesan: aiMsg?.el === "llm" ? <span style={{ color: aiMsg.ok ? "var(--success)" : "var(--danger,#ef4444)" }}><PesanGalat text={aiMsg.text} /></span> : null })}
        </div>

        {/* CARD: Pengisi Suara (TTS) */}
        <div className="card card-pad" style={{ marginTop: "1rem", maxWidth: 560 }}>
          <h3 className="card-title" style={{ marginBottom: "0.2rem", display: "flex", alignItems: "center", gap: 6 }}><Mic size={15} /> <Bi id="Pengisi Suara (TTS)" en="Voice (TTS)" />{tanda(dirty.tts)}</h3>
          <p className="muted" style={{ fontSize: "var(--text-xs)", marginBottom: "0.6rem" }}><Bi id="Suara narator: pilih penyedia → model → karakter suara (▶ dengar contoh)." en="Narrator voice: pick provider → model → character (▶ preview)." /></p>
          <div className="fld-row"><div className="k"><Bi id="Penyedia suara" en="Voice provider" /></div>
            <div className="radio-row">{ttsOpts.map((p) => <span key={p.provider_key} className={`radio-pill${ttsProv === p.provider_key ? " sel" : ""}`} onClick={() => { setTtsProv(p.provider_key); setTtsModel(""); setVoiceKey(""); setTtsAcct(""); }}>{p.display_name}</span>)}</div></div>
          {ttsProv && ttsModelOpts.filter((m) => m.provider_key === ttsProv).length > 0 && (
            <div className="fld-row"><div className="k"><Bi id="Model suara" en="Voice model" /><div className="sub"><Bi id="kualitas vs kecepatan" en="quality vs speed" /></div></div>
              <div className="radio-row">{pilMati(ttsModel, ttsModelOpts.filter((m) => m.provider_key === ttsProv))}{ttsModelOpts.filter((m) => m.provider_key === ttsProv).map((m) => <span key={m.model_key} title={priceTitle(m, "tts")} className={`radio-pill${ttsModel === m.model_key ? " sel" : ""}`} onClick={() => setTtsModel(m.model_key)}>{m.display_name}<ModelBadges m={m} /></span>)}</div></div>
          )}
          {ttsProv && (() => {
            // Kecocokan bahasa konten channel (0131): cocok = locale voice se-bahasa ATAU voice Multilingual.
            // Voice tak cocok TETAP bisa dipilih (mis. ElevenLabs multilingual sudah tertanda cocok),
            // tapi diberi tanda jelas agar tenant awam tidak salah pilih suara beda bahasa.
            const langPrim = (clang || "en-US").split("-")[0].toLowerCase();
            const fits = (v: VoiceOpt) => (v.language || "") === "Multilingual" || (v.locale || "").toLowerCase().startsWith(langPrim);
            const list = voiceAll.filter((v) => v.provider_key === ttsProv).slice().sort((a, b) => Number(fits(b)) - Number(fits(a)));
            return (
              <div className="fld-row"><div className="k"><Bi id="Karakter suara" en="Voice character" /><div className="sub"><Bi id="urut: cocok bahasa konten dulu" en="sorted: content-language match first" /></div></div>
                <div className="radio-row">{list.map((v) => <span key={v.voice_key} className={`radio-pill${(voiceKey || "") === v.voice_key ? " sel" : ""}`} title={fits(v) ? undefined : `Bahasa voice: ${v.language || v.locale || "?"} — beda dari bahasa konten channel ini`} onClick={() => setVoiceKey(v.voice_key)}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}><Mic size={13} />{v.display_name}{v.gender ? ` · ${v.gender}` : ""}
                    {!fits(v) && <span className="muted" style={{ fontSize: ".625rem" }}>· {v.language || v.locale}</span>}</span>
                  {v.preview_url ? <span role="button" aria-label={playingVoice === v.voice_key ? "Stop" : "Dengar contoh"} title={playingVoice === v.voice_key ? "Stop" : "Dengar contoh"} style={{ cursor: "pointer", marginLeft: 5, fontWeight: 600 }} onClick={(e) => { e.stopPropagation(); toggleVoice(v.voice_key, v.preview_url as string); }}>{playingVoice === v.voice_key ? "⏹" : "▶"}</span> : null}
                </span>)}</div></div>
            );
          })()}
          {acctPicker(ttsProv, ttsAcct, setTtsAcct)}
          {saveBar({ ubah: dirty.tts, sibuk: savingAi === "tts", simpan: saveTts, batal: undo.tts,
            pesan: aiMsg?.el === "tts" ? <span style={{ color: aiMsg.ok ? "var(--success)" : "var(--danger,#ef4444)" }}><PesanGalat text={aiMsg.text} /></span> : null })}
        </div>

        {/* CARD: Pembuat Visual (Image/Video Generator) */}
        <div className="card card-pad" style={{ marginTop: "1rem", maxWidth: 560 }}>
          <h3 className="card-title" style={{ marginBottom: "0.2rem", display: "flex", alignItems: "center", gap: 6 }}><ImageIcon size={15} /> <Bi id="Pembuat Visual (gambar/video)" en="Visual Generator (image/video)" />{tanda(dirty.visual)}</h3>
          <p className="muted" style={{ fontSize: "var(--text-xs)", marginBottom: "0.6rem" }}><Bi id="Tiap adegan dibuat AI: pilih penyedia → model → kualitas." en="Each scene is AI-made: pick provider → model → quality." /></p>
          <div className="fld-row"><div className="k"><Bi id="Penyedia" en="Provider" /></div>
            <div className="radio-row">{[...new Set(imgOpts.map((m) => m.provider_key))].map((pk) => <span key={pk} className={`radio-pill${visualProv === pk ? " sel" : ""}`} onClick={() => { setVisualProv(pk); setImgModel(""); setVisualAcct(""); }}>{provMap[pk]?.name ?? pk}</span>)}</div></div>
          {visualProv && (
            <div className="fld-row"><div className="k"><Bi id="Model" en="Model" /><div className="sub"><Bi id="gambar atau video" en="image or video" /></div></div>
              <div className="radio-row">{pilMati(imgModel, imgOpts.filter((m) => m.provider_key === visualProv))}{imgOpts.filter((m) => m.provider_key === visualProv).map((m) => <span key={m.model_key} title={priceTitle(m, m.component || "image")} className={`radio-pill${imgModel === m.model_key ? " sel" : ""}`} onClick={() => setImgModel(m.model_key)}>{m.display_name}<ModelBadges m={m} /></span>)}</div></div>
          )}
          {/* [19-Agu] Kenop mutu HANYA untuk model yang MENYATAKAN menerimanya (`default_params.
              supports_quality_tier` — pola sama dgn `supports_seed`, default TIDAK ⇒ model & vendor
              BARU otomatis aman). Temuan owner 18-Agu: tiga tombol ini sebenarnya parameter milik
              SATU pemasok (OpenAI `quality`); untuk Cloudflare/fal/Gemini — 9 dari 12 channel —
              mesin MENGABAIKANNYA, jadi tenant menekan tombol yang tak berpengaruh. Tuas mutu yang
              nyata berbeda per model dan sudah jadi DATA di katalog (steps 8 · 4 · 28), dan di fal
              beda "hemat" vs "terbaik" adalah beda MODEL. Mesin TIDAK disentuh — ia sudah benar. */}
          {(() => {
            const m = imgOpts.find((x) => x.model_key === imgModel);
            const dukung = Boolean((m?.default_params as Record<string, unknown> | null)?.supports_quality_tier);
            if (!dukung) {
              return imgModel ? (
                <div className="fld-row"><div className="k"><Bi id="Kualitas gambar" en="Image quality" /></div>
                  <div className="muted" style={{ fontSize: "var(--text-sm)" }}>
                    <Bi id="Mutu mengikuti model yang Anda pilih di atas — model ini tidak punya setelan mutu terpisah."
                        en="Quality follows the model you picked above — this model has no separate quality setting." />
                  </div></div>
              ) : null;
            }
            return (
              <div className="fld-row"><div className="k"><Bi id="Kualitas gambar" en="Image quality" /><div className="sub"><Bi id="makin tinggi makin bagus & makin mahal" en="higher = nicer & pricier" /></div></div>
                <div className="radio-row">{([["low", "Hemat", "Saver"], ["medium", "Seimbang", "Balanced"], ["high", "Terbaik", "Best"]] as [string, string, string][]).map(([q, idL, enL]) => <span key={q} className={`radio-pill${imgQuality === q ? " sel" : ""}`} onClick={() => setImgQuality(q)}><Bi id={idL} en={enL} /></span>)}</div></div>
            );
          })()}
          {acctPicker(visualProv, visualAcct, setVisualAcct)}
          {saveBar({ ubah: dirty.visual, sibuk: savingAi === "visual", simpan: saveVisual, batal: undo.visual,
            pesan: aiMsg?.el === "visual" ? <span style={{ color: aiMsg.ok ? "var(--success)" : "var(--danger,#ef4444)" }}><PesanGalat text={aiMsg.text} /></span> : null })}
        </div>

        {/* CARD: Judul Pembuka — kelas & pola SAMA dengan kartu Caption (fld-row/slider/switch/
            radio-pill/save-bar). Gaya ini kini per-channel (channels.hook_title_style, migrasi 0177);
            sebelumnya hanya ada di database tenant dan tak bisa disentuh dari layar mana pun. */}
        <div className="card card-pad" style={{ marginTop: "1rem", maxWidth: 860 }}>
          <h3 className="card-title" style={{ marginBottom: "0.35rem", display: "flex", alignItems: "center", gap: "0.5rem" }}><Bi id="Judul pembuka (hook)" en="Opening title (hook)" />{tanda(dirty.hook)}</h3>
          <p className="muted" style={{ fontSize: "var(--text-sm)", marginBottom: "1rem" }}><Bi id="Tulisan judul yang muncul di detik-detik awal video. Kata-katanya ditulis AI dari topik; di sini Anda atur tampilannya — bukan ada-tidaknya kalimat pembuka." en="On-screen title shown in the opening seconds. The AI writes the words; here you style it — not whether the spoken opening exists." /></p>
          <div className="cd-prv2">
            {/* Pratinjau: judul digambar FFmpeg drawtext yang memakai ukuran em LANGSUNG — tanpa
                ass_scale seperti caption (dibuktikan render: rumus yang salah meleset ~40%).
                Jangkar ATAS: baris pertama di position_y_pct, teks tumbuh ke bawah. */}
            <div className="cd-prv">
              <div className="cd-prv-canvas">
                <div style={{ position: "absolute", inset: 0, background: "radial-gradient(120% 70% at 50% 25%,transparent,rgba(0,0,0,.55))" }} />
                {(hook.enabled ?? true) ? (
                  <div style={{ position: "absolute", left: cq(40), right: cq(40),
                    top: `${hookNum("position_y_pct", 15)}%`, textAlign: "center", lineHeight: 1.15, whiteSpace: "pre-line",
                    fontFamily: `"${hookStr("font_name", "Anton")}",Geist,sans-serif`,
                    fontSize: cq(hookNum("font_size", 58)), color: hookStr("font_color", "#FFD700"),
                    textShadow: `0 0 ${cq(hookNum("outline", 4))} ${hookStr("border_color", "#000000")}, ${cq(hookNum("shadow", 3))} ${cq(hookNum("shadow", 3))} ${cq(2)} rgba(0,0,0,.85)` }}>
                    <Bi id={pecahBarisHook("Misteri Lubang Hitam yang Belum Terpecahkan", hookNum("max_chars_per_line", 25))}
                          en={pecahBarisHook("The Black Hole Mystery No One Solved", hookNum("max_chars_per_line", 25))} />
                  </div>
                ) : (
                  <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center" }}>
                    <span className="muted" style={{ fontSize: "var(--text-xs)" }}><Bi id="Tulisan judul dimatikan — kalimat pembuka tetap diucapkan" en="Title text off — the spoken opening remains" /></span>
                  </div>
                )}
              </div>
              <div className="muted" style={{ fontSize: "0.625rem", marginTop: "0.4rem", textAlign: "center" }}><Bi id="Contoh judul — teks asli ditulis AI" en="Sample title — real text written by AI" /></div>
            </div>
            <div>
              <div className="fld-row"><div className="k"><Bi id="Tampilkan judul" en="Show title" /><div className="sub"><Bi id="matikan = tulisan judulnya hilang; kalimat pembuka tetap diucapkan &amp; muncul di subtitle" en="off = the on-screen title is hidden; the spoken opening still plays and appears in subtitles" /></div></div>
                <label className="switch"><input type="checkbox" checked={Boolean(hook.enabled ?? true)} onChange={(e) => setHook({ ...hook, enabled: e.target.checked })} /><span className="track" /><span className="thumb" /></label></div>
              <div className="fld-row"><div className="k"><Bi id="Jenis huruf" en="Font" /></div>
                <div className="radio-row">{fontOpts.map((f) => <span key={f.name} className={`radio-pill${hookStr("font_name", "Anton") === f.name ? " sel" : ""}`} style={{ fontFamily: `"${f.name}",Geist,sans-serif` }} onClick={() => setHook({ ...hook, font_name: f.name })}>{f.name}</span>)}</div></div>
              <div className="fld-row"><div className="k"><Bi id="Ukuran huruf" en="Font size" /><div className="sub">{hookNum("font_size", 58)} px</div></div>
                <input type="range" className="slider" min={36} max={120} value={hookNum("font_size", 58)} onChange={(e) => setHook({ ...hook, font_size: +e.target.value })} /></div>
              <div className="fld-row"><div className="k"><Bi id="Posisi vertikal" en="Vertical position" /><div className="sub">{hookNum("position_y_pct", 15)}% <Bi id="dari atas" en="from top" /></div></div>
                <input type="range" className="slider" min={5} max={80} value={hookNum("position_y_pct", 15)} onChange={(e) => setHook({ ...hook, position_y_pct: +e.target.value })} /></div>
              <div className="fld-row"><div className="k"><Bi id="Warna teks" en="Text color" /></div>
                <input type="color" value={hookStr("font_color", "#FFD700")} onChange={(e) => setHook({ ...hook, font_color: e.target.value })} style={{ width: 44, height: 30, padding: 2, borderRadius: "var(--r-sm)", border: "1px solid var(--border)" }} /></div>
              <div className="fld-row"><div className="k"><Bi id="Garis tepi" en="Outline" /></div>
                <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", flex: 1 }}>
                  <input type="color" value={hookStr("border_color", "#000000")} onChange={(e) => setHook({ ...hook, border_color: e.target.value })} style={{ width: 44, height: 30, padding: 2, borderRadius: "var(--r-sm)", border: "1px solid var(--border)" }} />
                  <input type="range" className="slider" style={{ flex: 1 }} min={0} max={10} value={hookNum("outline", 4)} onChange={(e) => setHook({ ...hook, outline: +e.target.value })} /></div></div>
              <div className="fld-row"><div className="k"><Bi id="Bayangan teks" en="Text shadow" /><div className="sub"><Bi id="0 = tanpa bayangan" en="0 = no shadow" /></div></div>
                <input type="range" className="slider" min={0} max={10} value={hookNum("shadow", 3)} onChange={(e) => setHook({ ...hook, shadow: +e.target.value })} /></div>
              <div className="fld-row"><div className="k"><Bi id="Maks. huruf per baris" en="Max characters per line" /><div className="sub"><Bi id="batas atas; baris tetap dipotong agar muat layar" en="upper bound; lines still wrap to fit the screen" /></div></div>
                <input type="range" className="slider" min={12} max={40} value={hookNum("max_chars_per_line", 25)} onChange={(e) => setHook({ ...hook, max_chars_per_line: +e.target.value })} /></div>
            </div>
          </div>
          {saveBar({ ubah: dirty.hook, sibuk: savingHook, simpan: saveHook, batal: undo.hook,
            pesan: hookMsg ? <span style={{ color: hookMsg.startsWith("Gagal") ? "var(--danger,#ef4444)" : "var(--success)" }}>{hookMsg}</span> : <Bi id="Disimpan ke channel (judul pembuka)" en="Saves to channel (opening title)" /> })}
        </div>

        <div className="card card-pad" style={{ marginTop: "1rem", maxWidth: 860 }}>
          <h3 className="card-title" style={{ marginBottom: "0.35rem", display: "flex", alignItems: "center", gap: "0.5rem" }}><Bi id="Caption (subtitle video)" en="Caption (video subtitles)" />{tanda(dirty.cap)}</h3>
          <p className="muted" style={{ fontSize: "var(--text-sm)", marginBottom: "1rem" }}><Bi id="Tampilan teks subtitle yang muncul di dalam video (brand channel ini)." en="On-screen subtitle styling shown inside the video (this channel's brand)." /></p>
          <div className="cd-prv2">
            {/* Muat file font yang SAMA dengan yang dipakai mesin render (dari katalog `fonts`).
                Tanpa ini pratinjau selalu memakai Geist, apa pun pilihan tenant. */}
            <style>{fontOpts.filter((f) => f.file_url).map((f) =>
              `@font-face{font-family:"${f.name}";src:url("${f.file_url}") format("truetype");font-display:swap}`).join("")}</style>
            {/* Preview 9:16 LIVE — pakai nilai caption_style sebenarnya */}
            <div className="cd-prv">
              <div className="cd-prv-canvas">
                <div style={{ position: "absolute", inset: 0, background: "radial-gradient(120% 70% at 50% 25%,transparent,rgba(0,0,0,.55))" }} />
                {/* Pratinjau HARUS setara hasil video. Empat hal yang dulu membuatnya mustahil cocok:
                    (1) hurufnya selalu Geist — font pilihan tenant tak pernah dimuat; kini dimuat dari
                    katalog `fonts` (@font-face di bawah). (2) skalanya 0,18 asal-asalan; kini
                    skala kanvas (100cqw/1080) dikali ass_scale, karena mesin render mengecilkan
                    huruf sesuai metrik font (lihat migrasi 0175). (3) jangkarnya di tengah, mesin render menjangkar di
                    BAWAH → translateY(-100%). (4) marginnya 10px di kanvas 220px (=4,5%), padahal
                    mesin render 10px di 1080px (=0,9%). */}
                <div style={{ position: "absolute", left: cq(10), right: cq(10),
                  top: `${capNum("position_y_pct", 83)}%`, transform: "translateY(-100%)", textAlign: "center", lineHeight: 1.12,
                  fontFamily: `"${capStr("font_name", "Anton")}",Geist,sans-serif`, fontWeight: (cap.bold ?? true) ? 800 : 500, fontStyle: (cap.italic ?? false) ? "italic" : "normal",
                  fontSize: cq(capNum("font_size", 68) * (fontOpts.find((f) => f.name === capStr("font_name", "Anton"))?.ass_scale ?? 0.577)),
                  color: capStr("inactive_word_color", "#FFFFFF"),
                  textShadow: `0 0 ${cq(capNum("outline", 4))} ${capStr("outline_color", "#000000")}, ${cq(capNum("shadow", 2))} ${cq(capNum("shadow", 2))} ${cq(2)} rgba(0,0,0,.85)` }}>
                  {/* Dikelompokkan seperti mesin: `max_words_per_line` kata per baris
                      (`video_renderer._build_ass`). Kata TERAKHIR = kata yang sedang diucapkan. */}
                  {(() => {
                    const kata = ["Suara", "aneh", "di", "kedalaman"];
                    const n = Math.max(1, capNum("max_words_per_line", 3));
                    const capBaris: string[][] = [];
                    for (let i = 0; i < kata.length; i += n) capBaris.push(kata.slice(i, i + n));
                    return capBaris.map((baris, bi) => (
                      <div key={bi}>{baris.map((k, ki) => {
                        const aktif = bi === capBaris.length - 1 && ki === baris.length - 1;
                        return <span key={ki} style={aktif ? { color: capStr("active_word_color", "#FFD700") } : undefined}>{k}{ki < baris.length - 1 ? " " : ""}</span>;
                      })}</div>
                    ));
                  })()}
                </div>
              </div>
              <div className="muted" style={{ fontSize: "var(--text-xs)", textAlign: "center", marginTop: ".5rem" }}>Preview · 9:16</div>
            </div>
            {/* Kontrol — fld-row/slider/radio-pill/swatch */}
            <div>
              <div className="fld-row"><div className="k"><Bi id="Font" en="Font" /></div>
                <div className="radio-row">{fontOpts.map((f) => <span key={f.name} className={`radio-pill${capStr("font_name", "Anton") === f.name ? " sel" : ""}`} style={{ fontFamily: `"${f.name}",Geist,sans-serif` }} onClick={() => setCap({ ...cap, font_name: f.name })}>{f.name}</span>)}</div></div>
              <div className="fld-row"><div className="k"><Bi id="Ukuran font" en="Font size" /><div className="sub">{capNum("font_size", 68)}px</div></div>
                <input type="range" className="slider" min={36} max={120} value={capNum("font_size", 68)} onChange={(e) => setCap({ ...cap, font_size: +e.target.value })} /></div>
              <div className="fld-row"><div className="k"><Bi id="Posisi vertikal" en="Vertical position" /><div className="sub">{capNum("position_y_pct", 83)}% dari atas</div></div>
                <input type="range" className="slider" min={10} max={95} value={capNum("position_y_pct", 83)} onChange={(e) => setCap({ ...cap, position_y_pct: +e.target.value })} /></div>
              <div className="fld-row"><div className="k"><Bi id="Kata per baris" en="Words per line" /></div>
                <div className="radio-row">{[1, 2, 3, 4, 5].map((n) => <span key={n} className={`radio-pill${capNum("max_words_per_line", 3) === n ? " sel" : ""}`} onClick={() => setCap({ ...cap, max_words_per_line: n })}>{n}</span>)}</div></div>
              <div className="fld-row"><div className="k"><Bi id="Warna kata aktif" en="Active word color" /></div>
                <input type="color" value={capStr("active_word_color", "#FFD700")} onChange={(e) => setCap({ ...cap, active_word_color: e.target.value })} style={{ width: 44, height: 30, padding: 2, borderRadius: "var(--r-sm)", border: "1px solid var(--border)" }} /></div>
              <div className="fld-row"><div className="k"><Bi id="Warna kata lain" en="Other words color" /></div>
                <input type="color" value={capStr("inactive_word_color", "#FFFFFF")} onChange={(e) => setCap({ ...cap, inactive_word_color: e.target.value })} style={{ width: 44, height: 30, padding: 2, borderRadius: "var(--r-sm)", border: "1px solid var(--border)" }} /></div>
              <div className="fld-row"><div className="k"><Bi id="Garis tepi" en="Outline" /><div className="sub">{capNum("outline", 4)}px</div></div>
                <div style={{ display: "flex", gap: ".625rem", alignItems: "center" }}>
                  <input type="color" value={capStr("outline_color", "#000000")} onChange={(e) => setCap({ ...cap, outline_color: e.target.value })} style={{ width: 44, height: 30, padding: 2, borderRadius: "var(--r-sm)", border: "1px solid var(--border)" }} />
                  <input type="range" className="slider" style={{ flex: 1 }} min={0} max={10} value={capNum("outline", 4)} onChange={(e) => setCap({ ...cap, outline: +e.target.value })} /></div></div>
              {/* Bayangan & miring: sudah lama dibaca mesin render dan tersimpan di DB, tapi tak pernah
                  ada kenopnya di layar mana pun — hanya bisa diubah lewat database. Kini terjangkau tenant. */}
              <div className="fld-row"><div className="k"><Bi id="Bayangan teks" en="Text shadow" /><div className="sub"><Bi id="0 = tanpa bayangan" en="0 = no shadow" /></div></div>
                <input type="range" className="slider" min={0} max={10} value={capNum("shadow", 2)} onChange={(e) => setCap({ ...cap, shadow: +e.target.value })} /></div>
              <div className="fld-row"><div className="k"><Bi id="Tebal (bold)" en="Bold" /></div>
                <label className="switch"><input type="checkbox" checked={Boolean(cap.bold ?? true)} onChange={(e) => setCap({ ...cap, bold: e.target.checked })} /><span className="track" /><span className="thumb" /></label></div>
              <div className="fld-row"><div className="k"><Bi id="Miring (italic)" en="Italic" /></div>
                <label className="switch"><input type="checkbox" checked={Boolean(cap.italic ?? false)} onChange={(e) => setCap({ ...cap, italic: e.target.checked })} /><span className="track" /><span className="thumb" /></label></div>
            </div>
          </div>
          {saveBar({ ubah: dirty.cap, sibuk: savingBrand, simpan: saveCaption, batal: undo.cap,
            pesan: brandMsg ? <span style={{ color: brandMsg.startsWith("Gagal") || brandMsg.startsWith("Error") ? "var(--danger,#ef4444)" : "var(--success)" }}>{brandMsg}</span> : <Bi id="Disimpan ke channel (caption)" en="Saves to channel (caption)" /> })}
        </div>

        <div className="card card-pad" style={{ marginTop: "1rem", maxWidth: 560 }}>
          <h3 className="card-title" style={{ marginBottom: "0.35rem", display: "flex", alignItems: "center", gap: "0.5rem" }}><Bi id="Branded (CTA · logo · link)" en="Branded (CTA · logo · link)" />{tanda(dirty.brand)}</h3>
          <p className="muted" style={{ fontSize: "var(--text-sm)", marginBottom: "1.25rem" }}><Bi id="Sentuhan brand opsional di video & deskripsi (semua boleh kosong = tanpa branding)." en="Optional brand touches in video & description (all blank = no branding)." /></p>
          {/* [2026-08-13] MODE KETIGA `explicit`. Sebelumnya hanya ada dua, dan KEDUANYA melarang
              meminta apa pun kepada penonton — jadi tak ada satu pun cara mengubah penonton jadi
              pengikut. Larangan ajakan GENERIK tetap berlaku penuh di mesin naskah; mode ini hanya
              membuka SATU pintu sempit: ajakan yang khas video ini + alasannya, MENGGANTIKAN kalimat
              penutup (bukan menambah — jatah detik bagian penutup tidak berubah). */}
          <div className="fld-row"><div className="k">CTA<div className="sub"><Bi id="implicit=tanpa ajakan · soft-sell=sebut brand halus · ajakan=satu ajakan khas video ini" en="implicit=no ask · soft-sell=subtle brand · ask=one video-specific ask" /></div></div>
            <div className="radio-row">{[["implicit", "Implicit"], ["soft_sell", "Soft-sell"], ["explicit", "Ajakan"]].map(([v, l]) => <span key={v} className={`radio-pill${ctaMode === v ? " sel" : ""}`} onClick={() => setCtaMode(v)}>{l}</span>)}</div></div>
          {ctaMode === "soft_sell" && <>
            <div className="fld-row"><div className="k"><Bi id="Nama brand" en="Brand name" /></div><input className="input" value={brandName} onChange={(e) => setBrandName(e.target.value)} style={{ maxWidth: 280 }} /></div>
            <div className="fld-row"><div className="k"><Bi id="Teks CTA" en="CTA text" /></div><input className="input" value={ctaText} onChange={(e) => setCtaText(e.target.value)} placeholder="Follow for more" style={{ maxWidth: 280 }} /></div>
          </>}
          {ctaMode === "explicit" && <>
            <div className="fld-row"><div className="k"><Bi id="Arahan ajakan" en="Ask direction" /><div className="sub"><Bi id="Apa yang penonton dapat berikutnya — mesin menulis kalimatnya sendiri, khas tiap video. Kosong = mesin memilih sendiri." en="What the viewer gets next — the engine writes the line itself, specific to each video. Blank = engine decides." /></div></div>
              <input className="input" value={ctaText} onChange={(e) => setCtaText(e.target.value)} placeholder="mis. besok bahas sunnah bangun tidur" style={{ maxWidth: 360 }} /></div>
            <p className="muted" style={{ fontSize: "var(--text-xs)", margin: "-0.5rem 0 0.75rem" }}>
              <Bi id="Ajakan generik tetap dilarang mesin (“jangan lupa subscribe”, “smash like”) — yang diizinkan hanya ajakan yang masuk akal khusus untuk video itu."
                  en="Generic asks stay blocked (“don't forget to subscribe”, “smash like”) — only an ask that makes sense for that specific video is allowed." />
            </p>
          </>}
          <div className="fld-row"><div className="k"><Bi id="Logo brand" en="Brand logo" /><div className="sub"><Bi id="PNG transparan · maks 220×220px · overlay di video" en="transparent PNG · max 220×220px · video overlay" /></div></div>
            <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem", maxWidth: 360 }}>
              <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
                <label className="btn btn-secondary btn-sm" style={{ cursor: logoUploading ? "default" : "pointer", opacity: logoUploading ? 0.7 : 1 }}>
                  {logoUploading ? <Loader2 size={14} className="spin" /> : <Upload size={14} />} <Bi id="Unggah PNG" en="Upload PNG" />
                  <input type="file" accept="image/png,.png" disabled={logoUploading} onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadLogo(f); e.target.value = ""; }} style={{ display: "none" }} />
                </label>
                {brandLogo && <img src={brandLogo} alt="logo" style={{ height: 36, maxWidth: 96, objectFit: "contain", borderRadius: "var(--r-sm)", border: "1px solid var(--border)", background: "var(--surface-2)", padding: 3 }} />}
              </div>
              <input className="input input-mono" value={brandLogo} onChange={(e) => setBrandLogo(e.target.value)} placeholder="atau tempel URL https://… .png" style={{ fontSize: "var(--text-xs)" }} />
            </div></div>
          {brandLogo && <>
            <div className="fld-row"><div className="k"><Bi id="Posisi logo" en="Logo position" /></div>
              <div className="radio-row">{[["top-left", "↖"], ["top-right", "↗"], ["bottom-left", "↙"], ["bottom-right", "↘"]].map(([v, l]) => <span key={v} className={`radio-pill${logoPos === v ? " sel" : ""}`} onClick={() => setLogoPos(v)} style={{ fontSize: "1rem" }}>{l}</span>)}</div></div>
            <div className="fld-row"><div className="k"><Bi id="Ukuran logo" en="Logo size" /><div className="sub">{Math.round(logoSize * 100)}%</div></div>
              <input type="range" className="slider" min={5} max={30} value={Math.round(logoSize * 100)} onChange={(e) => setLogoSize(+e.target.value / 100)} /></div>
            <div className="fld-row"><div className="k"><Bi id="Opasitas logo" en="Logo opacity" /><div className="sub">{Math.round(logoOpacity * 100)}%</div></div>
              <input type="range" className="slider" min={20} max={100} value={Math.round(logoOpacity * 100)} onChange={(e) => setLogoOpacity(+e.target.value / 100)} /></div>
          </>}
          <div className="fld-row"><div className="k"><Bi id="Link landing (deskripsi)" en="Landing link (description)" /></div><input className="input input-mono" value={landingLink} onChange={(e) => setLandingLink(e.target.value)} placeholder="https://…" style={{ maxWidth: 320 }} /></div>
          {landingLink && <div className="fld-row"><div className="k"><Bi id="Posisi link" en="Link position" /></div>
            <div className="radio-row">{[["top", "Atas"], ["bottom", "Bawah"]].map(([v, l]) => <span key={v} className={`radio-pill${linkPos === v ? " sel" : ""}`} onClick={() => setLinkPos(v)}>{l}</span>)}</div></div>}
          {saveBar({ ubah: dirty.brand, sibuk: savingBr2, simpan: saveBranded, batal: undo.brand,
            pesan: br2Msg ? <span style={{ color: br2Msg.startsWith("Gagal") || br2Msg.startsWith("Error") ? "var(--danger,#ef4444)" : "var(--success)" }}>{br2Msg}</span> : <Bi id="Disimpan ke channel (branded)" en="Saves to channel (branded)" /> })}
        </div>

        <div className="card card-pad" style={{ marginTop: "1rem", maxWidth: 560 }}>
          <h3 className="card-title" style={{ marginBottom: "0.35rem", display: "flex", alignItems: "center", gap: "0.5rem" }}><Bi id="Operasional & mutu" en="Operations & quality" />{tanda(dirty.ops)}</h3>
          <p className="muted" style={{ fontSize: "var(--text-sm)", marginBottom: "1.25rem" }}><Bi id="Musik latar & ambang mutu (QC) per-channel." en="Background music & quality gate (QC) per-channel." /></p>
          <div className="fld-row"><div className="k"><Bi id="Aktifkan musik latar" en="Enable background music" /></div>
            <label className="switch"><input type="checkbox" checked={musicOn} onChange={(e) => setMusicOn(e.target.checked)} /><span className="track" /><span className="thumb" /></label></div>
          {musicOn && <>
            <div className="fld-row"><div className="k"><Bi id="Volume" en="Volume" /><div className="sub">{Math.round(musicVol * 100)}%</div></div>
              <input type="range" className="slider" min={0} max={50} value={Math.round(musicVol * 100)} onChange={(e) => setMusicVol(+e.target.value / 100)} /></div>
            <div className="fld-row"><div className="k"><Bi id="Mood default (opsional)" en="Default mood (optional)" /></div>
              <div className="radio-row">{["", "tegang", "misterius", "epik", "tenang", "ceria"].map((m) => <span key={m || "auto"} className={`radio-pill${musicMood === m ? " sel" : ""}`} onClick={() => setMusicMood(m)}>{m || "auto"}</span>)}</div></div>
          </>}
          <div className="fld-row"><div className="k"><Bi id="Skor viral min (QC)" en="Min viral score (QC)" /><div className="sub">{minScore}/100</div></div>
            <input type="range" className="slider" min={0} max={100} value={minScore} onChange={(e) => setMinScore(+e.target.value)} /></div>
          <div className="fld-row"><div className="k"><Bi id="Maks retry skrip" en="Max script retry" /></div>
            <div className="radio-row">{[1, 2, 3, 4, 5].map((n) => <span key={n} className={`radio-pill${maxRetry === n ? " sel" : ""}`} onClick={() => setMaxRetry(n)}>{n}</span>)}</div></div>
          {saveBar({ ubah: dirty.ops, sibuk: savingOps, simpan: saveOps, batal: undo.ops,
            pesan: opsMsg ? <span style={{ color: opsMsg.startsWith("Gagal") || opsMsg.startsWith("Error") ? "var(--danger,#ef4444)" : "var(--success)" }}>{opsMsg}</span> : <Bi id="Disimpan ke channel (operasional)" en="Saves to channel (operations)" /> })}
        </div>

        <div className="card card-pad" style={{ marginTop: "1rem", maxWidth: 560 }}>
          <h3 className="card-title" style={{ marginBottom: "0.35rem", display: "flex", alignItems: "center", gap: "0.5rem" }}><Bi id="Hashtag" en="Hashtags" />{tanda(dirty.tags)}</h3>
          <p className="muted" style={{ fontSize: "var(--text-sm)", marginBottom: "1rem" }}><Bi id="Hashtag postingan per niche di pool channel ini. Dikosongkan = otomatis pakai default niche." en="Post hashtags per niche in this channel's pool. Left empty = uses the niche default automatically." /></p>
          <div className="muted" style={{ fontSize: "var(--text-xs)", marginBottom: "0.75rem" }}><Bi id="Pisahkan dengan koma. Tanda # otomatis." en="Comma-separated. # added automatically." /></div>
          {pool.length === 0 && <div className="muted" style={{ fontSize: "var(--text-xs)" }}><Bi id="Pilih niche dulu di kartu Pengaturan di atas." en="Pick a niche in the Settings card above first." /></div>}
          {pool.map((pid) => {
            const nm = nicheOpts.find((o) => o.id === pid)?.name ?? pid;
            const def = (nicheDefaults[pid] ?? []).join(", ");
            return (
              <div key={pid} style={{ marginBottom: "0.625rem" }}>
                <label className="muted" style={{ fontSize: "var(--text-xs)", display: "block", marginBottom: "0.2rem" }}>{nm}</label>
                <input className="input" value={tags[pid] ?? ""} onChange={(e) => setTags({ ...tags, [pid]: e.target.value })} placeholder={def ? `Default niche: ${def}` : "space, science, viral"} />
              </div>
            );
          })}
          {saveBar({ ubah: dirty.tags, sibuk: savingHash, simpan: saveHashtags, batal: undo.tags,
            pesan: hashMsg ? <span style={{ color: hashMsg.startsWith("Gagal") || hashMsg.startsWith("Error") ? "var(--danger,#ef4444)" : "var(--success)" }}>{hashMsg}</span> : <Bi id="Disimpan ke channel (hashtag)" en="Saves to channel (hashtags)" /> })}
        </div>

        </>
      )}

      <ConfirmDialog
        open={!!confirmCfg}
        title={confirmCfg?.title}
        message={confirmCfg?.message}
        confirmLabel={confirmCfg?.confirmLabel}
        confirmClass={confirmCfg?.confirmClass}
        busy={busy}
        onConfirm={() => confirmCfg?.onConfirm()}
        onCancel={() => setConfirmCfg(null)}
      />
    </>
  );
}
