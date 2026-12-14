/* Sekretaris AI — Frontend (PWA, multi-pengguna) */
'use strict';

const $ = s => document.querySelector(s);
const C = window.SEKRETARIS_CONFIG;
const LS_CFG = 'sekretaris.cfg';
const MAX_REC = 120; // detik

// Preferensi perangkat (bukan data pengguna): mode suara, email terakhir, spreadsheet per email, izin Calendar.
let cfg = readLS(LS_CFG, { voice: 'auto', ruang: {} });
cfg.ruang = cfg.ruang || {};

let akun = null;        // {email, nama, foto}
let ruang = null;       // {spreadsheetId, folderId}
let kategori = [];      // dari sheet Kategori
let pengaturan = {};    // dari sheet Pengaturan (profil, gemini_api_key)
let coba = null;        // status masa coba dari server utama
let akses = null;       // aturan akses dari server: mode, langganan, kuota AI aplikasi
let cacheInstruksi = null; // daftar dibaca sekali lalu disimpan di memori; dibaca ulang saat ↻ atau setelah menyimpan
let audio = null;       // {data, mimeType, durasi}
let sumber = 'teks';
let teksAsli = '';

function readLS(k, d) { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (_) { return d; } }
function simpanCfg() { localStorage.setItem(LS_CFG, JSON.stringify(cfg)); }
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function toast(msg, err) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'show' + (err ? ' err' : '');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.className = '', err ? 5000 : 2500);
}
function busy(btn, on, label) {
  if (!btn.dataset.label) btn.dataset.label = btn.textContent;
  btn.disabled = on; btn.textContent = on ? label : btn.dataset.label;
}
function namaKategori(kode) { return (kategori.find(k => k.kode === kode) || {}).nama || kode; }
function kategoriAktif() { return kategori.filter(k => k.aktif !== false); }
const kunciSendiri = () => String(pengaturan.gemini_api_key || '').trim();

/** Galat yang memerlukan login ulang mengembalikan pengguna ke layar masuk. */
function tanganiGalat(e) {
  if (e && e.code === 'LOGIN') { tampilMasuk('Sesi Anda berakhir. Silakan masuk lagi.'); return; }
  if (e && (e.code === 'COBA_HABIS' || e.code === 'COBA_PENUH')) { coba = coba ? { ...coba, aktif: false } : coba; renderCoba(); }
  if (e && e.code === 'LANGGANAN') { if (akses) akses.boleh = false; renderCoba(); bukaLangganan(); }
  toast(e && e.message ? e.message : String(e), true);
}

/* ---------------- Masuk & menyiapkan ruang kerja ---------------- */
function tampilMasuk(pesan) {
  $('#layarMasuk').classList.remove('hidden');
  $('#masukStatus').textContent = pesan || '';
  $('#btnMasuk').disabled = false;
  $('#btnMasukLabel').textContent = cfg.email ? `Lanjutkan sebagai ${cfg.email}` : 'Masuk dengan Google';
}

$('#btnMasuk').onclick = () => {
  // G.masuk dipanggil langsung di sini (tanpa await sebelumnya) agar popup tidak diblokir.
  const p = G.masuk({ kalender: !!cfg.kal, hint: cfg.email });
  $('#btnMasuk').disabled = true;
  $('#masukStatus').textContent = 'Menunggu izin dari Google…';
  p.then(mulaiSesi).catch(e => { $('#btnMasuk').disabled = false; $('#masukStatus').textContent = e.message; });
};

let sesiKe = 0; // naik setiap masuk/keluar; proses sesi lama yang terlambat selesai diabaikan

async function mulaiSesi() {
  const ke = ++sesiKe;
  const basi = () => ke !== sesiKe;
  const st = t => { if (!basi()) $('#masukStatus').textContent = t; };
  try {
    st('Memeriksa akun…');
    const u = await G.profil();
    akun = { email: String(u.email || '').toLowerCase(), nama: u.name || '', foto: u.picture || '' };
    cfg.email = akun.email; simpanCfg();

    let reg = null;
    try {
      st('Mendaftarkan akun…');
      reg = await G.server('masuk', { nama: akun.nama });
      coba = reg.coba; akses = reg.akses;
    } catch (e) {
      if (e.code === 'LOGIN') throw e;
      coba = null; akses = null; // server utama tidak tersedia: aplikasi tetap jalan dengan kunci API sendiri
      toast('Server utama tidak bisa dihubungi. Masa coba AI tidak tersedia untuk sementara.', true);
    }

    st('Menyiapkan data di Google Drive Anda…');
    const kandidat = (reg && reg.spreadsheetId) || (cfg.ruang[akun.email] || {}).spreadsheetId;
    if (kandidat && await G.cekSpreadsheet(kandidat)) {
      ruang = { spreadsheetId: kandidat, folderId: (reg && reg.folderId) || (cfg.ruang[akun.email] || {}).folderId || '' };
    } else {
      st('Membuat folder "Sekretaris AI" dan spreadsheet di Drive Anda…');
      ruang = await G.buatRuangKerja(AI.TEMPLATE.umum.kategori);
      if (reg) { try { await G.server('catatData', ruang); } catch (_) { } }
    }
    cfg.ruang[akun.email] = ruang; simpanCfg();

    st('Memuat kategori…');
    const d = await G.bacaSemua(ruang.spreadsheetId);
    if (basi()) return;
    kategori = d.kategori; pengaturan = d.pengaturan; cacheInstruksi = null;

    $('#layarMasuk').classList.add('hidden');
    $('#navAdmin').classList.toggle('hidden', !(reg && reg.admin));
    fillKategoriFilter();
    renderCoba();
    updateMicHint();
  } catch (e) {
    if (basi()) return;
    if (e.code === 'LOGIN') G.keluar();
    tampilMasuk(e.message);
  }
}

/* ---------------- Masa coba ---------------- */
function fmtWaktu(iso) {
  try {
    const d = new Date(iso);
    const opsi = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' };
    if (d.getFullYear() !== new Date().getFullYear()) opsi.year = 'numeric';
    return d.toLocaleString('id-ID', opsi);
  }
  catch (_) { return iso; }
}
const tombolLangganan = '<button type="button" data-buka-langganan>Lihat paket langganan</button>';
function teksCoba() {
  if (akses && akses.berbayar && !akses.boleh) {
    return { cls: 'warn', html: `Masa coba sudah habis. ${tombolLangganan} untuk melanjutkan pemrosesan AI. Data Anda tetap bisa dibuka.` };
  }
  if (akses && akses.langganan && (akses.selamanya || !coba?.aktif)) {
    const s = akses.selamanya ? '<b>Lisensi selamanya</b> aktif' : `Langganan aktif sampai <b>${esc(fmtWaktu(akses.aktif_sampai))}</b>`;
    if (akses.sisa_harian > 0 && !kunciSendiri()) return { cls: 'ok', html: `${s}. Sisa AI hari ini: <b>${akses.sisa_harian} dari ${akses.kuota_harian}</b>.` };
    return { cls: 'ok', html: s + (kunciSendiri() ? ' · AI memakai kunci Gemini Anda.' : '. <button type="button" data-buka-set>Isi kunci API Gemini</button> untuk memakai AI.') };
  }
  if (kunciSendiri()) return { cls: 'ok', html: 'AI memakai <b>kunci API Gemini Anda sendiri</b>.' };
  if (!coba) return { cls: 'warn', html: 'Masa coba tidak tersedia. <button type="button" data-buka-set>Isi kunci API Gemini</button>' };
  if (coba.aktif) {
    const waktu = coba.berakhir ? `, berlaku sampai ${esc(fmtWaktu(coba.berakhir))}` : ` selama ${coba.jam} jam sejak pemakaian pertama`;
    return { cls: 'info', html: `Coba AI gratis: <b>${coba.sisa} dari ${coba.maks}</b> proses tersisa${waktu}.` };
  }
  if (akses && akses.berbayar) return { cls: 'warn', html: `Masa coba AI sudah habis. ${tombolLangganan}` };
  return { cls: 'warn', html: 'Masa coba AI sudah habis. <button type="button" data-buka-set>Isi kunci API Gemini Anda</button> (gratis dari Google AI Studio).' };
}
function renderCoba() {
  const t = teksCoba();
  const box = $('#infoCoba');
  box.className = 'info-coba ' + t.cls;
  box.innerHTML = t.html;
  $('#sCoba').innerHTML = t.html.replace(/<button[^>]*data-buka-set[^>]*>.*?<\/button>/, 'Isi kunci di bawah ini');
  $('#sLangganan').classList.toggle('hidden', !(akses && akses.berbayar));
}
document.addEventListener('click', e => {
  if (e.target.closest('[data-buka-set]')) openSetting();
  if (e.target.closest('[data-buka-langganan]')) { $('#dlgSetting').open && $('#dlgSetting').close(); bukaLangganan(); }
});

/** Satu pintu untuk semua panggilan AI: kunci sendiri dulu, lalu masa coba. */
async function panggilAI(input) {
  if (akses && akses.berbayar && !akses.boleh) {
    const e = new Error('Masa coba sudah habis. Berlangganan untuk melanjutkan.'); e.code = 'LANGGANAN'; throw e;
  }
  const body = AI.buatBody(input, kategoriAktif(), pengaturan.profil || '');
  // Kuota AI aplikasi (masa coba atau paket langganan) dipakai lebih dulu; setelah itu kunci pribadi.
  if (akses ? akses.ai_aplikasi : (coba && coba.aktif)) {
    const label = akses && akses.sisa_harian > 0 ? (akses.selamanya ? ' (lisensi)' : ' (kuota langganan)') : ' (masa coba)';
    try {
      const r = await G.server('ai', { body });
      coba = r.coba; akses = r.akses || akses; renderCoba();
      return { hasil: r.hasil, model: r.model + label };
    } catch (e) {
      if (!kunciSendiri() || !['COBA_HABIS', 'COBA_PENUH', 'SERVER'].includes(e.code)) throw e;
    }
  }
  if (kunciSendiri()) return AI.langsung(body, kunciSendiri(), C.GEMINI_MODELS);
  const e = new Error(akses && akses.berbayar && akses.langganan
    ? 'Kuota AI harian paket Anda sudah habis. Coba lagi besok, atau isi kunci API Gemini Anda di Pengaturan.'
    : 'Masa coba AI sudah habis. Masukkan kunci API Gemini Anda di Pengaturan.');
  e.code = 'COBA_HABIS';
  throw e;
}

function fillKategoriFilter() {
  const sel = $('#fKategori'); const v = sel.value;
  sel.innerHTML = '<option value="">Semua kategori</option>' +
    kategori.map(k => `<option value="${esc(k.kode)}">${esc(k.nama)}${k.aktif === false ? ' (nonaktif)' : ''}</option>`).join('');
  sel.value = v;
}

/* ---------------- Suara ---------------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const isAndroid = /Android/i.test(navigator.userAgent);
let recording = false, rec = null, base = '', sessFinal = '';
let mediaRec = null, chunks = [], t0 = 0, timer = null;

function voiceMode() {
  const m = cfg.voice || 'auto';
  if (m === 'gemini') return 'gemini';
  return SR ? 'browser' : 'gemini';
}
function updateMicHint() {
  $('#micHint').textContent = voiceMode() === 'browser'
    ? 'Mode dikte: teks muncul saat Anda bicara dan bisa diedit sebelum diproses.'
    : `Mode rekam: suara dikirim ke Gemini untuk ditranskripsi (maks. ${MAX_REC} detik).`;
}
function setRecUI(on) {
  $('#btnMic').classList.toggle('on', on);
  $('#micLabel').textContent = on ? 'Stop' : 'Bicara';
}

$('#btnMic').onclick = () => recording ? stopRec() : startRec();
function startRec() { voiceMode() === 'browser' ? startSR() : startMedia(); }
function stopRec() {
  recording = false;
  if (rec) { try { rec.stop(); } catch (_) { } }
  if (mediaRec && mediaRec.state !== 'inactive') mediaRec.stop();
}

function startSR() {
  const ta = $('#teks');
  rec = new SR();
  rec.lang = 'id-ID';
  rec.interimResults = true;
  rec.continuous = !isAndroid; // Chrome Android menggandakan hasil bila continuous
  base = ta.value.trim() ? ta.value.trim() + ' ' : '';
  sessFinal = '';
  rec.onresult = e => {
    let fin = '', intr = '';
    for (let i = 0; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) fin += r[0].transcript + ' '; else intr += r[0].transcript;
    }
    sessFinal = fin;
    ta.value = (base + fin + intr).replace(/\s+/g, ' ').trimStart();
  };
  rec.onerror = e => {
    if (e.error === 'no-speech' || e.error === 'aborted') return;
    recording = false; setRecUI(false);
    toast(e.error === 'not-allowed' ? 'Izin mikrofon ditolak' : 'Pengenalan suara: ' + e.error, true);
  };
  rec.onend = () => {
    base = (base + sessFinal).replace(/\s+/g, ' ').trim() + ' ';
    sessFinal = '';
    if (recording) { try { rec.start(); } catch (_) { recording = false; setRecUI(false); } }
    else setRecUI(false);
  };
  recording = true; sumber = 'suara'; setRecUI(true);
  rec.start();
}

async function startMedia() {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return toast('Perangkat tidak mendukung perekaman', true);
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch (_) { return toast('Izin mikrofon ditolak', true); }
  const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find(t => MediaRecorder.isTypeSupported(t)) || '';
  mediaRec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
  chunks = [];
  mediaRec.ondataavailable = e => e.data.size && chunks.push(e.data);
  mediaRec.onstop = async () => {
    stream.getTracks().forEach(t => t.stop());
    clearInterval(timer); recording = false; setRecUI(false);
    try {
      const wav = await toWav16k(new Blob(chunks, { type: mediaRec.mimeType }));
      audio = { data: await blobToB64(wav), mimeType: 'audio/wav', durasi: Math.round((Date.now() - t0) / 1000) };
      sumber = 'suara';
      showAudioInfo();
    } catch (e) { toast('Gagal memproses rekaman: ' + e.message, true); }
  };
  mediaRec.start(); t0 = Date.now(); recording = true; setRecUI(true);
  timer = setInterval(() => {
    const s = Math.round((Date.now() - t0) / 1000);
    $('#micLabel').textContent = 'Stop ' + s + 's';
    if (s >= MAX_REC) stopRec();
  }, 500);
}

function showAudioInfo() {
  const box = $('#audioInfo');
  if (!audio) { box.classList.add('hidden'); return; }
  box.innerHTML = `Rekaman siap (${audio.durasi} detik) <button type="button" id="btnHapusAudio">hapus</button>`;
  box.classList.remove('hidden');
  $('#btnHapusAudio').onclick = () => { audio = null; showAudioInfo(); };
}

/** Ubah rekaman (webm/mp4) menjadi WAV mono 16 kHz — format yang pasti didukung Gemini & ukurannya kecil. */
async function toWav16k(blob) {
  const AC = window.AudioContext || window.webkitAudioContext;
  const ac = new AC();
  const buf = await blob.arrayBuffer();
  // bentuk callback agar kompatibel dengan Safari lama sekaligus browser modern
  const decoded = await new Promise((res, rej) => {
    const p = ac.decodeAudioData(buf, res, rej);
    if (p && p.then) p.then(res, rej);
  });
  ac.close();
  const rate = 16000;
  const off = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, Math.ceil(decoded.duration * rate), rate);
  const src = off.createBufferSource(); src.buffer = decoded; src.connect(off.destination); src.start();
  const ch = (await off.startRendering()).getChannelData(0);
  const dv = new DataView(new ArrayBuffer(44 + ch.length * 2));
  const str = (o, s) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); dv.setUint32(4, 36 + ch.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  str(36, 'data'); dv.setUint32(40, ch.length * 2, true);
  for (let i = 0; i < ch.length; i++) {
    const s = Math.max(-1, Math.min(1, ch[i]));
    dv.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([dv], { type: 'audio/wav' });
}
function blobToB64(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1]);
    r.onerror = rej; r.readAsDataURL(blob);
  });
}

/* ---------------- Proses & pratinjau ---------------- */
$('#btnProses').onclick = async () => {
  if (recording) { stopRec(); await new Promise(r => setTimeout(r, 600)); }
  const teks = $('#teks').value.trim();
  if (!teks && !audio) return toast('Instruksi masih kosong', true);
  const btn = $('#btnProses');
  busy(btn, true, 'Memproses…');
  try {
    const r = await panggilAI(audio ? { audio, teks } : { teks });
    const items = (r.hasil.items || []).map(it => AI.normalisasi(it, kategoriAktif()));
    if (audio && r.hasil.transkrip) $('#teks').value = r.hasil.transkrip;
    teksAsli = r.hasil.transkrip || teks;
    renderPreview(items, r.model);
  } catch (e) { tanganiGalat(e); }
  finally { busy(btn, false); }
};

function sel(name, opts, v) {
  return `<select class="f-${name}">${opts.map(([val, lab]) =>
    `<option value="${esc(val)}"${val === v ? ' selected' : ''}>${esc(lab)}</option>`).join('')}</select>`;
}

function renderPreview(items, model) {
  const box = $('#preview');
  if (!items.length) { box.innerHTML = '<p class="hint">Tidak ada butir instruksi yang terdeteksi.</p>'; return; }
  box.innerHTML = `<div class="pv-head"><b>${items.length} butir terdeteksi</b><small>periksa lalu simpan · ${esc(model || '')}</small></div>` +
    items.map(it => `
    <div class="card item">
      <div class="item-top">
        <input class="f-ringkasan" value="${esc(it.ringkasan)}" aria-label="Ringkasan">
        <button type="button" class="x" data-del aria-label="Hapus butir">✕</button>
      </div>
      <div class="grid">
        <label>Kategori ${sel('kategori', kategoriAktif().map(k => [k.kode, k.nama]), it.kategori)}</label>
        <label>Jenis ${sel('jenis', AI.JENIS.map(j => [j, j]), it.jenis)}</label>
        <label>Prioritas ${sel('prioritas', AI.PRIORITAS.map(p => [p, p]), it.prioritas)}</label>
        <label>Tenggat <input type="date" class="f-tenggat" value="${esc(it.tenggat)}"></label>
        <label>Jam <input type="time" class="f-jam" value="${esc(it.jam)}"></label>
        <label>Pihak terkait <input class="f-pihak_terkait" value="${esc(it.pihak_terkait)}"></label>
      </div>
      <label class="full">Tindak lanjut <input class="f-tindak_lanjut" value="${esc(it.tindak_lanjut)}"></label>
    </div>`).join('') +
    `<div class="row"><button type="button" data-batal>Batal</button><button type="button" class="primary" data-simpan>Simpan semua</button></div>`;
}

$('#preview').addEventListener('click', async e => {
  if (e.target.closest('[data-del]')) {
    e.target.closest('.item').remove();
    if (!$('#preview .item')) $('#preview').innerHTML = '';
  } else if (e.target.closest('[data-batal]')) {
    $('#preview').innerHTML = '';
  } else if (e.target.closest('[data-simpan]')) {
    const btn = e.target.closest('[data-simpan]');
    const items = [...document.querySelectorAll('#preview .item')].map(el => {
      const g = c => el.querySelector('.f-' + c).value.trim();
      return AI.normalisasi({ ringkasan: g('ringkasan'), kategori: g('kategori'), jenis: g('jenis'), prioritas: g('prioritas'),
        tenggat: g('tenggat'), jam: g('jam'), pihak_terkait: g('pihak_terkait'), tindak_lanjut: g('tindak_lanjut') }, kategoriAktif());
    });
    busy(btn, true, 'Menyimpan…');
    try {
      const r = await simpanButir(items);
      toast(`${r.jumlah} butir tersimpan` + (r.kalender ? ` · ${r.kalender} masuk Calendar` : '') + (r.gagalKal ? ` · ${r.gagalKal} gagal ke Calendar` : ''));
      $('#preview').innerHTML = ''; $('#teks').value = ''; audio = null; showAudioInfo(); sumber = 'teks'; teksAsli = '';
      cacheInstruksi = null;
    } catch (err) { tanganiGalat(err); busy(btn, false); }
  }
});

/** Menulis butir ke sheet Instruksi milik pengguna, dan ke Calendar bila diizinkan. */
async function simpanButir(items) {
  const kmap = {}; kategori.forEach(k => kmap[k.kode] = k);
  const now = new Date();
  const dibuat = `${AI.tglLokal(now)} ${AI.jamLokal(now)}`;
  const stamp = dibuat.replace(/\D/g, '').slice(2);
  const zona = AI.tz();
  const bolehKal = cfg.kal && G.punyaKalender();
  let nKal = 0, gagalKal = 0;
  const rows = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    let eventId = '';
    if (bolehKal && (it.jenis === 'agenda' || it.jenis === 'pengingat') && it.tenggat && kmap[it.kategori] && kmap[it.kategori].ke_kalender) {
      try { eventId = await G.buatAcara(it, teksAsli, namaKategori(it.kategori), zona); nKal++; }
      catch (e) { if (e.code === 'LOGIN') throw e; eventId = 'GAGAL: ' + e.message; gagalKal++; }
    }
    rows.push(['S' + stamp + i + Math.random().toString(36).slice(2, 5), dibuat, sumber === 'suara' ? 'suara' : 'teks',
      String(teksAsli || '').slice(0, 5000), it.ringkasan, it.kategori, it.jenis, it.prioritas, it.tenggat, it.jam,
      it.pihak_terkait, it.tindak_lanjut, 'baru', eventId]);
  }
  await G.tambahInstruksi(ruang.spreadsheetId, rows);
  return { jumlah: rows.length, kalender: nKal, gagalKal };
}

/* ---------------- Daftar ---------------- */
async function loadList(segarkan) {
  const box = $('#list');
  try {
    if (!cacheInstruksi || segarkan === true) {
      box.innerHTML = '<p class="hint">Memuat…</p>';
      cacheInstruksi = await G.bacaInstruksi(ruang.spreadsheetId);
    }
    let rows = cacheInstruksi.slice();
    const fs = $('#fStatus').value, fk = $('#fKategori').value;
    if (fs === 'aktif') rows = rows.filter(r => r.status === 'baru' || r.status === 'proses');
    else if (fs) rows = rows.filter(r => r.status === fs);
    if (fk) rows = rows.filter(r => r.kategori === fk);
    renderList(rows.reverse().slice(0, 300));
  } catch (e) { box.innerHTML = ''; tanganiGalat(e); }
}

function renderList(rows) {
  const box = $('#list');
  if (!rows.length) { box.innerHTML = '<p class="hint">Tidak ada data.</p>'; return; }
  const ada = rows.filter(r => r.tenggat).sort((a, b) => (a.tenggat + a.jam).localeCompare(b.tenggat + b.jam));
  const tanpa = rows.filter(r => !r.tenggat);
  const t = AI.tglLokal(new Date());
  box.innerHTML = [...ada, ...tanpa].map(r => {
    const aktif = r.status === 'baru' || r.status === 'proses';
    const telat = aktif && r.tenggat && r.tenggat < t;
    const waktu = r.tenggat ? `📅 ${esc(r.tenggat)}${r.jam ? ' ' + esc(r.jam) : ''}` : '';
    return `<div class="card li p-${esc(r.prioritas)}${telat ? ' telat' : ''}${aktif ? '' : ' done'}">
      <div class="li-top"><span class="badge">${esc(namaKategori(r.kategori))}</span><span class="jenis">${esc(r.jenis)}</span>
        ${r.event_id && !r.event_id.startsWith('GAGAL') ? '<span class="cal" title="Ada di Google Calendar">🗓</span>' : ''}</div>
      <div class="li-title">${esc(r.ringkasan)}</div>
      <div class="li-meta">${waktu}${telat ? ' <b class="lewat">lewat tenggat</b>' : ''}${r.pihak_terkait ? ' · 👤 ' + esc(r.pihak_terkait) : ''}</div>
      ${r.tindak_lanjut ? `<div class="li-tl">→ ${esc(r.tindak_lanjut)}</div>` : ''}
      <div class="li-act">
        ${sel('status', AI.STATUS.map(s => [s, s]), r.status).replace('<select', `<select data-id="${esc(r.id)}" aria-label="Status"`)}
      </div>
    </div>`;
  }).join('');
}

$('#list').addEventListener('change', async e => {
  const s = e.target.closest('select[data-id]');
  if (!s) return;
  s.disabled = true;
  const it = (cacheInstruksi || []).find(r => r.id === s.dataset.id);
  try {
    const baris = await G.ubahStatus(ruang.spreadsheetId, s.dataset.id, s.value, it && it._row);
    if (it) { it.status = s.value; it._row = baris; }
    toast('Status diperbarui'); loadList();
  }
  catch (err) { tanganiGalat(err); s.disabled = false; }
});
$('#fStatus').onchange = () => loadList();
$('#fKategori').onchange = () => loadList();
$('#btnRefresh').onclick = () => loadList(true);

/* ---------------- Navigasi ---------------- */
document.querySelectorAll('nav.bottom button').forEach(b => b.onclick = () => {
  document.querySelectorAll('nav.bottom button').forEach(x => x.classList.toggle('active', x === b));
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.id === 'tab-' + b.dataset.tab));
  if (b.dataset.tab === 'daftar') loadList();
  if (b.dataset.tab === 'kategori') bukaKategori();
  if (b.dataset.tab === 'admin') Admin.buka();
});

/* ---------------- Kategori (kriteria milik pengguna) ---------------- */
function bukaKategori() {
  $('#kProfil').value = pengaturan.profil || '';
  $('#kTemplate').innerHTML = '<option value="">Isi dari template…</option>' +
    Object.entries(AI.TEMPLATE).map(([k, t]) => `<option value="${esc(k)}">${esc(t.nama)}</option>`).join('');
  renderKategori(kategori);
}

function renderKategori(list) {
  $('#kList').innerHTML = list.map(k => `
    <div class="kat" data-kode="${esc(k.kode || '')}">
      <div class="item-top">
        <input class="k-nama" value="${esc(k.nama)}" maxlength="60" placeholder="Nama kategori" aria-label="Nama kategori">
        <button type="button" class="x" data-hapus aria-label="Hapus kategori">✕</button>
      </div>
      <textarea class="k-desk" rows="2" maxlength="300" placeholder="Keterangan untuk AI, mis. tagihan, transfer, belanja bulanan" aria-label="Keterangan">${esc(k.deskripsi)}</textarea>
      <div class="k-opsi">
        <label><input type="checkbox" class="k-kal"${k.ke_kalender !== false ? ' checked' : ''}> Masuk Calendar</label>
        <label><input type="checkbox" class="k-aktif"${k.aktif !== false ? ' checked' : ''}> Aktif</label>
      </div>
    </div>`).join('') || '<p class="hint">Belum ada kategori. Tambahkan atau pilih template.</p>';
}

function kumpulkanKategori() {
  return [...document.querySelectorAll('#kList .kat')].map(el => ({
    kode: el.dataset.kode,
    nama: el.querySelector('.k-nama').value.trim(),
    deskripsi: el.querySelector('.k-desk').value.trim(),
    ke_kalender: el.querySelector('.k-kal').checked,
    aktif: el.querySelector('.k-aktif').checked,
  }));
}

$('#kTambah').onclick = () => {
  const now = kumpulkanKategori();
  now.push({ kode: '', nama: '', deskripsi: '', ke_kalender: true, aktif: true });
  renderKategori(now);
  const inputs = document.querySelectorAll('#kList .k-nama');
  inputs[inputs.length - 1].focus();
};

$('#kList').addEventListener('click', e => {
  const b = e.target.closest('[data-hapus]');
  if (!b) return;
  const el = b.closest('.kat');
  if (el.dataset.kode && !confirm('Hapus kategori ini? Catatan lama tetap ada, tetapi labelnya tampil sebagai kode. Untuk menyembunyikan saja, matikan Aktif.')) return;
  el.remove();
  if (!$('#kList .kat')) renderKategori([]);
});

$('#kTemplate').onchange = e => {
  const t = AI.TEMPLATE[e.target.value];
  e.target.value = '';
  if (!t) return;
  if (!confirm(`Ganti daftar di layar dengan template "${t.nama}"? Perubahan baru tersimpan setelah Anda menekan Simpan kategori.`)) return;
  renderKategori(t.kategori);
};

$('#kUrung').onclick = () => bukaKategori();

$('#kSimpan').onclick = async () => {
  let rows;
  try { rows = AI.rapikanKategori(kumpulkanKategori()); } catch (e) { return toast(e.message, true); }
  const btn = $('#kSimpan');
  busy(btn, true, 'Menyimpan…');
  try {
    await G.tulisKategori(ruang.spreadsheetId, rows);
    pengaturan.profil = $('#kProfil').value.trim().slice(0, 300);
    await G.tulisPengaturan(ruang.spreadsheetId, pengaturan);
    kategori = rows;
    fillKategoriFilter();
    renderKategori(kategori);
    toast(`${kategoriAktif().length} kategori aktif tersimpan`);
  } catch (err) { tanganiGalat(err); }
  finally { busy(btn, false); }
};

/* ---------------- Pengaturan ---------------- */
function openSetting() {
  if (akun) {
    $('#sNama').textContent = akun.nama || akun.email;
    $('#sEmail').textContent = akun.email;
    $('#sFoto').src = akun.foto || 'icons/icon-192.png';
  }
  if (ruang) $('#sSheet').href = G.urlSpreadsheet(ruang.spreadsheetId);
  $('#sKunci').value = kunciSendiri();
  $('#sKunci').type = 'password'; $('#sLihat').textContent = 'Lihat';
  $('#sVoice').value = cfg.voice || 'auto';
  $('#sKalender').checked = !!cfg.kal && G.punyaKalender();
  $('#sKalenderInfo').textContent = cfg.kal && !G.punyaKalender()
    ? 'Izin Calendar belum diberikan di sesi ini. Nyalakan lagi untuk memberi izin.'
    : 'Izin Calendar akan diminta saat Anda menyalakannya. Berlaku untuk perangkat ini.';
  renderCoba();
  $('#dlgSetting').showModal();
}
$('#btnSetting').onclick = openSetting;
$('#btnTutup').onclick = () => $('#dlgSetting').close();
$('#sLihat').onclick = () => {
  const i = $('#sKunci'); const lihat = i.type === 'password';
  i.type = lihat ? 'text' : 'password'; $('#sLihat').textContent = lihat ? 'Sembunyikan' : 'Lihat';
};

$('#sKalender').onchange = e => {
  if (!e.target.checked) { cfg.kal = false; simpanCfg(); toast('Agenda tidak lagi diteruskan ke Calendar'); return; }
  // Minta izin tambahan langsung dari ketukan pengguna.
  G.masuk({ kalender: true, hint: cfg.email }).then(() => {
    if (G.punyaKalender()) { cfg.kal = true; simpanCfg(); toast('Agenda akan diteruskan ke Google Calendar'); }
    else { e.target.checked = false; toast('Izin Calendar tidak diberikan', true); }
    $('#sKalenderInfo').textContent = 'Berlaku untuk perangkat ini.';
  }).catch(err => { e.target.checked = false; toast(err.message, true); });
};

$('#formSetting').onsubmit = async e => {
  e.preventDefault();
  cfg.voice = $('#sVoice').value; simpanCfg(); updateMicHint();
  const kunciBaru = $('#sKunci').value.trim();
  const btn = e.submitter || $('#formSetting .primary');
  if (kunciBaru !== kunciSendiri()) {
    busy(btn, true, 'Memeriksa kunci…');
    try {
      if (kunciBaru && !(await AI.cekKunci(kunciBaru))) throw new Error('Kunci API tidak valid. Salin ulang dari Google AI Studio.');
      pengaturan.gemini_api_key = kunciBaru;
      await G.tulisPengaturan(ruang.spreadsheetId, pengaturan);
      renderCoba();
      toast(kunciBaru ? 'Kunci API tersimpan di spreadsheet Anda' : 'Kunci API dihapus');
    } catch (err) { busy(btn, false); return tanganiGalat(err); }
    busy(btn, false);
  } else {
    toast('Pengaturan tersimpan');
  }
  $('#dlgSetting').close();
};

$('#btnKeluar').onclick = () => {
  sesiKe++;
  G.keluar();
  akun = null; ruang = null; kategori = []; pengaturan = {}; coba = null; akses = null; cacheInstruksi = null;
  $('#navAdmin').classList.add('hidden');
  document.querySelector('nav.bottom button[data-tab="catat"]').click();
  $('#dlgSetting').close();
  $('#preview').innerHTML = ''; $('#list').innerHTML = ''; $('#teks').value = '';
  tampilMasuk('Anda sudah keluar.');
};

/* ---------------- Langganan (transfer rekening + unggah bukti) ---------------- */
const rp = n => 'Rp' + Number(n || 0).toLocaleString('id-ID');
const LABEL_STATUS = {
  menunggu_bayar: 'Menunggu pembayaran', menunggu_verifikasi: 'Bukti sedang diperiksa', aktif_sementara: 'Aktif sementara, sedang diperiksa',
  lunas: 'Lunas', ditolak: 'Ditolak', kedaluwarsa: 'Kedaluwarsa',
};
let tagihan = null; // {transaksi, rekening, instruksi_bayar}

async function bukaLangganan() {
  const d = $('#dlgLangganan');
  if (!d.open) d.showModal();
  $('#lIsi').innerHTML = '<p class="hint">Memuat paket…</p>';
  try {
    const p = await G.server('paket');
    const terbuka = (p.transaksi || []).find(t => t.status === 'menunggu_bayar' && new Date(t.batas_bayar) > new Date())
      || (p.transaksi || []).find(t => ['menunggu_verifikasi', 'aktif_sementara'].includes(t.status))
      || ((p.transaksi || [])[0] && p.transaksi[0].status === 'ditolak' ? p.transaksi[0] : null);
    if (terbuka) { tagihan = { transaksi: terbuka, rekening: p.rekening, instruksi_bayar: p.instruksi_bayar }; renderTagihan(p.transaksi); }
    else renderPaket(p);
  } catch (e) { $('#lIsi').innerHTML = ''; tanganiGalat(e); }
}

function statusAksesHtml() {
  if (!akses) return '';
  if (akses.selamanya) return '<p class="info-coba ok">Akun Anda memiliki <b>lisensi selamanya</b>. Tidak perlu membeli paket.</p>';
  if (akses.langganan) return `<p class="info-coba ok">Langganan aktif sampai <b>${esc(fmtWaktu(akses.aktif_sampai))}</b>. Membeli paket lagi akan menambah masa aktif.</p>`;
  return '';
}

function riwayatHtml(list) {
  if (!list || !list.length) return '';
  return '<h3 class="l-sub">Riwayat</h3>' + list.map(t => `<div class="l-riwayat"><span>${esc(t.paket_nama)} · ${rp(t.total_bayar)}</span>
    <span class="st st-${esc(t.status)}">${esc(LABEL_STATUS[t.status] || t.status)}</span></div>`).join('');
}

let periodeDipilih = '';
function renderPaket(p) {
  if (akses && akses.selamanya) { $('#lIsi').innerHTML = statusAksesHtml() + riwayatHtml(p.transaksi); return; }
  if (!p.paket.length) { $('#lIsi').innerHTML = statusAksesHtml() + '<p class="hint">Admin belum menyiapkan paket langganan.</p>'; return; }
  // Pilihan Bulanan/Tahunan muncul bila admin menyiapkan paket untuk kedua periode
  const ada = ['bulanan', 'tahunan'].filter(x => p.paket.some(k => k.periode === x));
  if (ada.length === 2 && !ada.includes(periodeDipilih)) periodeDipilih = 'tahunan';
  const bulan = p.paket.find(k => k.periode === 'bulanan'), tahun = p.paket.find(k => k.periode === 'tahunan');
  const hemat = bulan && tahun ? Math.round((1 - tahun.harga / (bulan.harga * 12)) * 100) : 0;
  const toggle = ada.length === 2 ? `<div class="seg periode">
      <button type="button" data-periode="bulanan" class="${periodeDipilih === 'bulanan' ? 'active' : ''}">Bulanan</button>
      <button type="button" data-periode="tahunan" class="${periodeDipilih === 'tahunan' ? 'active' : ''}">Tahunan${hemat > 0 ? ` <small>hemat ${hemat}%</small>` : ''}</button>
    </div>` : '';
  const tampil = p.paket.filter(k => ada.length < 2 || k.periode === periodeDipilih || k.periode === 'lainnya');
  const per = k => k.periode === 'bulanan' ? ' / bulan' : k.periode === 'tahunan' ? ' / tahun' : '';
  $('#lIsi').innerHTML = statusAksesHtml() + '<p class="hint">Pilih paket, lalu bayar lewat transfer bank dan unggah buktinya.</p>' + toggle +
    tampil.map(k => `<button type="button" class="paket" data-paket="${esc(k.id)}">
      <span class="paket-nama">${esc(k.nama)}</span>
      <span class="paket-harga">${rp(k.harga)}<small>${per(k)}</small></span>
      <span class="hint">${k.periode === 'tahunan' ? `setara ${rp(Math.round(k.harga / 12))} per bulan · ` : ''}${k.durasi_hari} hari${k.kuota_ai_harian ? ' · ' + k.kuota_ai_harian + ' proses AI per hari' : ''}</span>
    </button>`).join('') + riwayatHtml(p.transaksi);
  $('#lIsi')._paket = p;
}

function renderTagihan(riwayat) {
  const { transaksi: t, rekening, instruksi_bayar } = tagihan;
  const bisaUnggah = t.status === 'menunggu_bayar' || t.status === 'ditolak';
  let atas = '';
  if (t.status === 'ditolak') atas = `<p class="info-coba warn">Bukti ditolak: ${esc(t.alasan_tolak)}. Unggah bukti yang benar, atau <button type="button" data-paket-baru>pilih paket lagi</button>.</p>`;
  else if (t.status === 'menunggu_verifikasi') atas = '<p class="info-coba info">Bukti sudah kami terima. Admin memeriksanya paling lambat 1×24 jam, lalu langganan aktif otomatis.</p>';
  else if (t.status === 'aktif_sementara') atas = '<p class="info-coba ok">Langganan sudah aktif sementara. Admin tetap memeriksa bukti Anda dalam 1×24 jam.</p>';
  $('#lIsi').innerHTML = atas + `
    <div class="tagihan">
      <span class="hint">${esc(t.paket_nama)} · ${esc(t.order_id)}</span>
      <div class="total"><b>${rp(t.total_bayar)}</b><button type="button" class="kecil" data-salin="${t.total_bayar}">Salin</button></div>
      <span class="hint">${rp(t.nominal_paket)} + kode unik ${t.kode_unik}. Transfer <b>tepat</b> sejumlah ini.</span>
      ${t.status === 'menunggu_bayar' ? `<span class="hint">Bayar sebelum ${esc(fmtWaktu(t.batas_bayar))}.</span>` : ''}
    </div>
    ${bisaUnggah ? `<h3 class="l-sub">Rekening tujuan</h3>` + rekening.map(r => `<div class="rek">
        <div><b>${esc(r.bank)}</b> ${esc(r.nomor)}<br><span class="hint">a.n. ${esc(r.atas_nama)}</span></div>
        <button type="button" class="kecil" data-salin="${esc(r.nomor)}">Salin</button></div>`).join('') +
      `<p class="hint">${esc(instruksi_bayar || '')}</p>
      <label class="lbl" for="lBukti">Bukti transfer (foto atau PDF, maks. 2 MB)</label>
      <input id="lBukti" type="file" accept="image/*,application/pdf">
      <button type="button" class="primary lebar" id="lUnggah">Unggah bukti</button>` : ''}
    ${t.status === 'menunggu_bayar' ? '<button type="button" class="link-biasa" data-paket-baru>Ganti paket</button>' : ''}` + riwayatHtml(riwayat);
}

$('#lIsi').addEventListener('click', async e => {
  const pr = e.target.closest('[data-periode]');
  if (pr) { periodeDipilih = pr.dataset.periode; renderPaket($('#lIsi')._paket); return; }
  const salin = e.target.closest('[data-salin]');
  if (salin) {
    try { await navigator.clipboard.writeText(salin.dataset.salin); toast('Disalin: ' + salin.dataset.salin); }
    catch (_) { toast(salin.dataset.salin); }
    return;
  }
  if (e.target.closest('[data-paket-baru]')) {
    $('#lIsi').innerHTML = '<p class="hint">Memuat paket…</p>';
    try { renderPaket(await G.server('paket')); } catch (err) { tanganiGalat(err); }
    return;
  }
  const pk = e.target.closest('[data-paket]');
  if (pk) {
    pk.disabled = true;
    try { tagihan = await G.server('bayar', { paket_id: pk.dataset.paket }); renderTagihan(); }
    catch (err) { pk.disabled = false; tanganiGalat(err); }
    return;
  }
  if (e.target.closest('#lUnggah')) {
    const f = $('#lBukti').files[0];
    if (!f) return toast('Pilih file bukti transfer dulu', true);
    const btn = $('#lUnggah');
    busy(btn, true, 'Mengunggah…');
    try {
      const data = await siapkanBukti(f);
      const r = await G.server('unggahBukti', { order_id: tagihan.transaksi.order_id, data });
      tagihan.transaksi = r.transaksi;
      const st = await G.server('status');
      akses = st.akses; coba = st.akses.coba; renderCoba();
      renderTagihan(st.transaksi);
      toast('Bukti transfer terkirim');
    } catch (err) { busy(btn, false); tanganiGalat(err); }
  }
});
$('#lTutup').onclick = () => $('#dlgLangganan').close();
$('#sLangganan').onclick = () => { $('#dlgSetting').close(); bukaLangganan(); };

/** Foto dikecilkan di perangkat (sisi terpanjang 1600 px, sekitar 300 KB) agar unggahan cepat dan Drive admin hemat. */
async function siapkanBukti(file) {
  if (file.type === 'application/pdf') {
    if (file.size > 2 * 1024 * 1024) throw new Error('PDF maksimal 2 MB. Kirim tangkapan layar sebagai gantinya.');
    return blobToB64(file);
  }
  if (!file.type.startsWith('image/')) throw new Error('Bukti harus berupa foto atau PDF');
  const img = await new Promise((res, rej) => {
    const u = URL.createObjectURL(file), i = new Image();
    i.onload = () => { URL.revokeObjectURL(u); res(i); };
    i.onerror = () => rej(new Error('Foto tidak bisa dibaca. Coba format JPG atau PNG.'));
    i.src = u;
  });
  const skala = Math.min(1, 1600 / Math.max(img.width, img.height));
  const cv = document.createElement('canvas');
  cv.width = Math.round(img.width * skala); cv.height = Math.round(img.height * skala);
  const cx = cv.getContext('2d');
  cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height);
  cx.drawImage(img, 0, 0, cv.width, cv.height);
  let blob = null;
  for (const q of [0.82, 0.7, 0.58, 0.45]) {
    blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', q));
    if (blob && blob.size <= 300 * 1024) break;
  }
  if (!blob || blob.size > 2 * 1024 * 1024) throw new Error('Foto terlalu besar');
  return blobToB64(blob);
}

/* ---------------- Admin ---------------- */
const Admin = (() => {
  let bagian = 'ringkasan';
  const isi = () => $('#aIsi');
  const tgl = iso => (iso ? fmtWaktu(iso) : '–');

  function buka(b) {
    if (b) bagian = b;
    document.querySelectorAll('#aNav button').forEach(x => x.classList.toggle('active', x.dataset.a === bagian));
    isi().innerHTML = '<p class="hint">Memuat…</p>';
    ({ ringkasan, verifikasi, pengaturan: setelan, paket, rekening, pengguna, transaksi })[bagian]().catch(e => { isi().innerHTML = ''; tanganiGalat(e); });
  }

  async function ringkasan() {
    const r = await G.server('adminRingkasan');
    const kotak = (l, v, w) => `<div class="stat${w ? ' warn' : ''}"><span>${l}</span><b>${v}</b></div>`;
    isi().innerHTML = `<div class="stats">
      ${kotak('Mode', r.mode === 'berbayar' ? 'Berbayar' : 'Gratis')}
      ${kotak('Pengguna', r.pengguna)}
      ${kotak('Aktif hari ini', r.aktif_hari_ini)}
      ${kotak('Pelanggan aktif', r.pelanggan_aktif)}
      ${kotak('Lisensi selamanya', r.lisensi_selamanya)}
      ${kotak('Bukti menunggu', r.antrean + (r.antrean_terlambat ? ` (${r.antrean_terlambat} lewat batas)` : ''), r.antrean_terlambat)}
      ${kotak('Pendapatan bulan ini', rp(r.pendapatan_bulan_ini))}
      ${kotak('Kuota AI coba hari ini', r.kuota_global_terpakai + ' / ' + r.kuota_global_harian)}
    </div>`;
  }

  async function verifikasi() {
    const list = await G.server('adminAntrean');
    isi().innerHTML = '<p class="hint">Cocokkan nominal dengan <b>mutasi rekening</b> di aplikasi bank, bukan hanya dari gambar bukti.</p>' +
      (list.map(t => `<div class="card antre${t.terlambat ? ' telat' : ''}" data-order="${esc(t.order_id)}">
        <div class="li-top"><b>${rp(t.total_bayar)}</b><span class="st st-${esc(t.status)}">${esc(LABEL_STATUS[t.status])}</span></div>
        <div>${esc(t.email)} · ${esc(t.paket_nama)}</div>
        <div class="hint">${esc(t.order_id)} · diunggah ${esc(tgl(t.bukti_diunggah))}${t.terlambat ? ' · <b class="lewat">lewat 1×24 jam</b>' : ''}</div>
        <div class="row"><a href="${esc(t.url_bukti)}" target="_blank" rel="noopener">Lihat bukti ↗</a></div>
        <div class="row"><button type="button" data-tolak>Tolak</button><button type="button" class="primary" data-setujui>Setujui</button></div>
      </div>`).join('') || '<p class="hint">Tidak ada bukti yang menunggu. 🎉</p>');
  }

  async function setelan() {
    const s = await G.server('adminPengaturan');
    const pil = (id, opts, v) => `<select id="${id}">${opts.map(([a, b]) => `<option value="${a}"${a === v ? ' selected' : ''}>${b}</option>`).join('')}</select>`;
    const angka = (id, v) => `<input id="${id}" type="number" min="0" value="${esc(v)}">`;
    isi().innerHTML = `<form id="aSetForm" class="card form-admin">
      <label>Mode akses ${pil('as_mode', [['gratis', 'Gratis (setelah coba, pakai kunci sendiri)'], ['berbayar', 'Berbayar (setelah coba, wajib langganan)']], s.mode_akses)}</label>
      <label>Sumber AI pelanggan ${pil('as_sumber', [['kunci_sendiri', 'Kunci Gemini milik pelanggan'], ['aplikasi', 'Kunci aplikasi (dengan kuota harian paket)']], s.sumber_ai_pelanggan)}</label>
      <label>Aktivasi sementara saat bukti diunggah ${pil('as_sementara', [['nonaktif', 'Tidak, tunggu verifikasi'], ['aktif', 'Ya, aktif dulu lalu diperiksa']], s.aktivasi_sementara)}</label>
      <div class="grid">
        <label>Batas bayar (jam) ${angka('as_bayar', s.batas_bayar_jam)}</label>
        <label>Target verifikasi (jam) ${angka('as_ver', s.batas_verifikasi_jam)}</label>
        <label>Masa coba (jam) ${angka('as_cjam', s.coba_jam)}</label>
        <label>Jatah coba AI awal (proses) ${angka('as_cmaks', s.coba_maks)}
          <span class="preset">${[5, 15, 25].map(n => `<button type="button" data-cmaks="${n}">${n}</button>`).join('')}</span></label>
        <label>Kuota AI harian akun lisensi selamanya ${angka('as_lisensi', s.kuota_ai_lisensi)}</label>
        <label>Kuota coba harian semua pengguna ${angka('as_global', s.kuota_global_harian)}</label>
      </div>
      <label>Instruksi pembayaran <textarea id="as_instruksi" rows="2" maxlength="500">${esc(s.instruksi_bayar)}</textarea></label>
      <button type="submit" class="primary lebar">Simpan pengaturan</button>
    </form>`;
    $('#aSetForm').onclick = e => { const b = e.target.closest('[data-cmaks]'); if (b) $('#as_cmaks').value = b.dataset.cmaks; };
    $('#aSetForm').onsubmit = async e => {
      e.preventDefault();
      const v = id => $('#' + id).value;
      try {
        await G.server('adminPengaturan', { nilai: { mode_akses: v('as_mode'), sumber_ai_pelanggan: v('as_sumber'), aktivasi_sementara: v('as_sementara'),
          batas_bayar_jam: v('as_bayar'), batas_verifikasi_jam: v('as_ver'), coba_jam: v('as_cjam'), coba_maks: v('as_cmaks'),
          kuota_global_harian: v('as_global'), kuota_ai_lisensi: v('as_lisensi'), instruksi_bayar: v('as_instruksi') } });
        toast('Pengaturan tersimpan');
      } catch (err) { tanganiGalat(err); }
    };
  }

  /** Editor daftar sederhana untuk Paket dan Rekening. */
  function editor(judul, kolom, data, aksi, baru) {
    const baris = r => `<div class="card ed-baris">${kolom.map(([k, lab, tipe, opsi]) => tipe === 'cek'
      ? `<label class="cek"><input type="checkbox" data-k="${k}"${r[k] !== false ? ' checked' : ''}> ${lab}</label>`
      : tipe === 'pilih'
      ? `<label>${lab}<select data-k="${k}">${opsi.map(([v, l]) => `<option value="${v}"${String(r[k] || opsi[0][0]) === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>`
      : `<label>${lab}<input data-k="${k}" ${tipe === 'angka' ? 'type="number" min="0"' : ''} value="${esc(r[k] ?? '')}"></label>`).join('')}
      <input type="hidden" data-k="id" value="${esc(r.id || '')}"><button type="button" class="x" data-hapus-baris aria-label="Hapus">✕</button></div>`;
    isi().innerHTML = `<p class="hint">${judul}</p><div id="edList">${data.map(baris).join('')}</div>
      <button type="button" class="ghost" id="edTambah">+ Tambah</button>
      <button type="button" class="primary lebar" id="edSimpan">Simpan</button>`;
    $('#edTambah').onclick = () => $('#edList').insertAdjacentHTML('beforeend', baris(baru));
    $('#edList').onclick = e => { if (e.target.closest('[data-hapus-baris]')) e.target.closest('.ed-baris').remove(); };
    // Periode ditebak dari nama paket ("Tahunan" → tahunan) selama admin belum memilihnya sendiri
    $('#edList').oninput = e => {
      if (e.target.dataset.k === 'periode') { e.target.dataset.dipilih = '1'; return; }
      if (e.target.dataset.k !== 'nama') return;
      const sel = e.target.closest('.ed-baris').querySelector('select[data-k=periode]');
      if (!sel || sel.dataset.dipilih) return;
      const n = e.target.value;
      sel.value = /tahun/i.test(n) ? 'tahunan' : /bulan/i.test(n) ? 'bulanan' : /hari|minggu|semester/i.test(n) ? 'lainnya' : sel.value;
    };
    $('#edSimpan').onclick = async () => {
      const daftar = [...document.querySelectorAll('#edList .ed-baris')].map(el => {
        const o = {};
        el.querySelectorAll('[data-k]').forEach(i => o[i.dataset.k] = i.type === 'checkbox' ? i.checked : i.value.trim());
        return o;
      });
      try { const hasil = await G.server(aksi, { daftar }); toast('Tersimpan'); editor(judul, kolom, hasil, aksi, baru); }
      catch (err) { tanganiGalat(err); }
    };
  }

  async function paket() {
    editor('Harga ditentukan di sini. Buat satu paket Bulanan dan satu Tahunan agar pengguna bisa memilih; durasinya otomatis 30 dan 365 hari. Pengguna hanya memilih paket; total bayar dihitung server.',
      [['nama', 'Nama paket'], ['periode', 'Periode', 'pilih', [['bulanan', 'Bulanan'], ['tahunan', 'Tahunan'], ['lainnya', 'Lainnya (isi durasi)']]],
        ['harga', 'Harga (Rp)', 'angka'], ['durasi_hari', 'Durasi hari (untuk Lainnya)', 'angka'],
        ['kuota_ai_harian', 'Kuota AI per hari (0 = kunci sendiri)', 'angka'], ['aktif', 'Ditawarkan', 'cek']],
      await G.server('adminPaket'), 'adminPaket', { nama: '', periode: 'bulanan', harga: '', durasi_hari: 30, kuota_ai_harian: 0, aktif: true });
  }

  async function rekening() {
    editor('Rekening tujuan transfer yang ditampilkan kepada pengguna.',
      [['bank', 'Bank'], ['nomor', 'Nomor rekening'], ['atas_nama', 'Atas nama'], ['aktif', 'Ditampilkan', 'cek']],
      await G.server('adminRekening'), 'adminRekening', { bank: '', nomor: '', atas_nama: '', aktif: true });
  }

  const formAkses = email => `<form class="form-akses" data-email="${esc(email)}">
      <select name="jenis">
        <option value="bulanan">Beri 1 bulan</option><option value="tahunan">Beri 1 tahun</option>
        <option value="hari">Beri sejumlah hari</option><option value="selamanya">Lisensi selamanya</option>
      </select>
      <input name="hari" type="number" min="1" placeholder="Jumlah hari" class="hidden">
      <input name="catatan" maxlength="120" placeholder="Catatan, mis. sponsor, mitra, hibah" class="hidden">
      <button type="submit" class="kecil">Terapkan</button>
    </form>`;

  let filterLisensi = false;
  async function pengguna(cari = '') {
    const list = await G.server('adminPengguna', { cari, lisensi: filterLisensi });
    const status = p => p.selamanya ? `<span class="st st-lunas">Selamanya</span>${p.lisensi_catatan ? ' · ' + esc(p.lisensi_catatan) : ''}`
      : p.aktif_sampai && new Date(p.aktif_sampai) > new Date() ? 'aktif sampai ' + esc(tgl(p.aktif_sampai)) : 'tidak aktif';
    isi().innerHTML = `<div class="filters"><input id="aCari" placeholder="Cari email atau nama" value="${esc(cari)}"><button type="button" id="aCariBtn" class="kecil">Cari</button></div>
      <label class="cek"><input type="checkbox" id="aFLis"${filterLisensi ? ' checked' : ''}> Hanya akun lisensi selamanya</label>
      <details class="card"><summary><b>Atur akses akun lain</b> <span class="hint">(boleh yang belum pernah masuk, mis. sponsor)</span></summary>
        <input id="aEmailBaru" type="email" placeholder="email@gmail.com" style="margin-top:8px">${formAkses('')}</details>` +
      (list.map(p => `<div class="card li">
        <div class="li-title">${esc(p.nama || p.email)}</div>
        <div class="hint">${esc(p.email)} · ${p.terdaftar ? 'daftar ' + esc(tgl(p.terdaftar)) : 'belum pernah masuk'}${p.terakhir_masuk ? ' · terakhir ' + esc(tgl(p.terakhir_masuk)) : ''}</div>
        <div class="hint">Akses: ${status(p)} · coba terpakai ${p.coba_terpakai}</div>
        ${p.selamanya ? `<button type="button" class="kecil" data-cabut="${esc(p.email)}">Cabut lisensi selamanya</button>` : formAkses(p.email)}
      </div>`).join('') || '<p class="hint">Tidak ditemukan.</p>');
    $('#aCariBtn').onclick = () => pengguna($('#aCari').value).catch(tanganiGalat);
    $('#aFLis').onchange = e => { filterLisensi = e.target.checked; pengguna($('#aCari').value).catch(tanganiGalat); };
  }

  let dataTransaksi = [];
  async function transaksi() {
    dataTransaksi = await G.server('adminTransaksi');
    isi().innerHTML = `<button type="button" class="ghost" id="aCsv">Unduh CSV</button>` +
      (dataTransaksi.map(t => `<div class="l-riwayat"><span>${esc(t.email)}<br><small class="hint">${esc(t.paket_nama)} · ${esc(tgl(t.dibuat))}</small></span>
        <span>${rp(t.total_bayar)}<br><span class="st st-${esc(t.status)}">${esc(LABEL_STATUS[t.status] || t.status)}</span></span></div>`).join('') || '<p class="hint">Belum ada transaksi.</p>');
    $('#aCsv').onclick = () => {
      const kol = ['order_id', 'email', 'paket_nama', 'nominal_paket', 'kode_unik', 'total_bayar', 'status', 'dibuat', 'bukti_diunggah', 'diperiksa_oleh', 'diperiksa_pada', 'alasan_tolak'];
      const sel = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const csv = [kol.join(','), ...dataTransaksi.map(t => kol.map(k => sel(t[k])).join(','))].join('\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' }));
      a.download = `transaksi-sekretaris-ai-${AI.tglLokal(new Date())}.csv`;
      a.click();
    };
  }

  $('#aIsi').addEventListener('change', e => {
    const f = e.target.closest('.form-akses');
    if (f && e.target.name === 'jenis') {
      f.hari.classList.toggle('hidden', e.target.value !== 'hari');
      f.catatan.classList.toggle('hidden', e.target.value !== 'selamanya');
    }
  });
  $('#aIsi').addEventListener('submit', async e => {
    const f = e.target.closest('.form-akses');
    if (!f) return;
    e.preventDefault();
    const email = f.dataset.email || ($('#aEmailBaru') || {}).value || '';
    const atur = { email, jenis: f.jenis.value, hari: f.hari.value, catatan: f.catatan.value };
    if (!email) return toast('Isi email akunnya', true);
    if (atur.jenis === 'hari' && !(Number(atur.hari) > 0)) return toast('Isi jumlah hari', true);
    const lab = { bulanan: '1 bulan', tahunan: '1 tahun', hari: atur.hari + ' hari', selamanya: 'lisensi selamanya' }[atur.jenis];
    if (!confirm(`Beri ${lab} untuk ${email}?`)) return;
    try { await G.server('adminPengguna', { atur }); toast('Akses diperbarui: ' + lab); pengguna($('#aCari').value); }
    catch (err) { tanganiGalat(err); }
  });
  $('#aNav').onclick = e => { const b = e.target.closest('button[data-a]'); if (b) buka(b.dataset.a); };
  $('#aIsi').addEventListener('click', async e => {
    const kartu = e.target.closest('[data-order]');
    if (kartu && (e.target.closest('[data-setujui]') || e.target.closest('[data-tolak]'))) {
      const setuju = !!e.target.closest('[data-setujui]');
      let alasan = '';
      if (!setuju) { alasan = prompt('Alasan penolakan (dibaca pengguna):', 'Dana belum masuk ke rekening'); if (!alasan) return; }
      else if (!confirm('Dana sudah Anda cek di mutasi rekening?')) return;
      kartu.querySelectorAll('button').forEach(b => b.disabled = true);
      try {
        await G.server('adminPutuskan', { order_id: kartu.dataset.order, keputusan: setuju ? 'setujui' : 'tolak', alasan });
        toast(setuju ? 'Disetujui, langganan aktif' : 'Ditolak');
        kartu.remove();
      } catch (err) { kartu.querySelectorAll('button').forEach(b => b.disabled = false); tanganiGalat(err); }
    }
    const cabut = e.target.closest('[data-cabut]');
    if (cabut) {
      if (!confirm('Cabut lisensi selamanya untuk ' + cabut.dataset.cabut + '?')) return;
      try { await G.server('adminPengguna', { atur: { email: cabut.dataset.cabut, jenis: 'cabut_selamanya' } }); toast('Lisensi dicabut'); pengguna($('#aCari').value); }
      catch (err) { tanganiGalat(err); }
    }
  });

  return { buka };
})();

/* ---------------- Start ---------------- */
updateMicHint();
if (!G.terkonfigurasi()) {
  tampilMasuk('Aplikasi belum dikonfigurasi: pemilik aplikasi perlu mengisi CLIENT_ID dan SERVER_URL di config.js.');
  $('#btnMasuk').disabled = true;
} else {
  $('#btnMasuk').disabled = true;
  $('#btnMasukLabel').textContent = 'Memuat layanan Google…';
  G.siapGIS().then(() => {
    if (G.pulihkan()) mulaiSesi(); else tampilMasuk();
  }).catch(e => tampilMasuk(e.message));
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
