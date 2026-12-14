/* Sekretaris AI — akses Google: login (Google Identity Services), Drive, Sheets, Calendar, dan server utama.
 * Izin drive.file hanya memberi akses ke file yang DIBUAT aplikasi ini, bukan seluruh isi Drive pengguna. */
'use strict';

window.G = (() => {
  const C = window.SEKRETARIS_CONFIG;
  const SC_DRIVE = 'https://www.googleapis.com/auth/drive.file';
  const SC_CAL = 'https://www.googleapis.com/auth/calendar.events';
  const SC_BASE = `openid email profile ${SC_DRIVE}`;
  const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
  const DRIVE = 'https://www.googleapis.com/drive/v3/files';
  const LS_TOK = 'sekretaris.tok';

  const HEADERS = ['id', 'dibuat', 'sumber', 'teks_asli', 'ringkasan', 'kategori', 'jenis',
    'prioritas', 'tenggat', 'jam', 'pihak_terkait', 'tindak_lanjut', 'status', 'event_id'];
  const COL = HEADERS.reduce((o, h, i) => (o[h] = i, o), {});
  const KAT_HEADERS = ['kode', 'nama', 'deskripsi', 'ke_kalender', 'aktif'];
  const SET_KEYS = ['profil', 'gemini_api_key'];

  let tok = null; // {token, exp, scope}

  const salah = (msg, code) => { const e = new Error(msg); if (code) e.code = code; return e; };
  const terkonfigurasi = () => !/GANTI/.test(C.CLIENT_ID + C.SERVER_URL);

  /* ---------- Login ---------- */
  function siapGIS() {
    return new Promise((res, rej) => {
      let n = 0;
      (function cek() {
        if (window.google && google.accounts && google.accounts.oauth2) return res();
        if (++n > 100) return rej(salah('Gagal memuat layanan Google. Periksa koneksi internet.'));
        setTimeout(cek, 100);
      })();
    });
  }

  /** Membuka jendela izin Google. Harus dipanggil LANGSUNG dari ketukan pengguna, tanpa await sebelumnya,
   *  agar popup tidak diblokir browser. Panggil siapGIS() lebih dulu saat aplikasi dimuat. */
  function masuk({ kalender = false, hint = '' } = {}) {
    if (!terkonfigurasi()) return Promise.reject(salah('Aplikasi belum dikonfigurasi: isi CLIENT_ID dan SERVER_URL di config.js.'));
    if (!(window.google && google.accounts && google.accounts.oauth2)) {
      return Promise.reject(salah('Layanan Google masih dimuat. Tunggu sebentar lalu coba lagi.'));
    }
    const scope = SC_BASE + (kalender ? ' ' + SC_CAL : '');
    return new Promise((resolve, reject) => {
      const tc = google.accounts.oauth2.initTokenClient({
        client_id: C.CLIENT_ID,
        scope,
        include_granted_scopes: true,
        login_hint: hint || undefined,
        callback: r => {
          if (r.error) return reject(salah(r.error_description || r.error));
          if (!google.accounts.oauth2.hasGrantedAllScopes(r, SC_DRIVE)) {
            return reject(salah('Izin Google Drive diperlukan agar data Anda bisa disimpan di Drive Anda sendiri. Silakan masuk lagi dan centang izin Drive.'));
          }
          tok = { token: r.access_token, exp: Date.now() + (Number(r.expires_in || 3600) - 60) * 1000, scope: r.scope || scope };
          try { sessionStorage.setItem(LS_TOK, JSON.stringify(tok)); } catch (_) { }
          resolve(tok);
        },
        error_callback: e => reject(salah(e && e.type === 'popup_closed' ? 'Jendela masuk ditutup sebelum selesai.'
          : e && e.type === 'popup_failed_to_open' ? 'Popup diblokir browser. Izinkan popup untuk situs ini.' : 'Masuk gagal.')),
      });
      tc.requestAccessToken({ prompt: '' });
    });
  }

  function pulihkan() {
    try {
      const s = JSON.parse(sessionStorage.getItem(LS_TOK));
      if (s && s.exp > Date.now()) { tok = s; return true; }
    } catch (_) { }
    return false;
  }

  function keluar() {
    tok = null;
    try { sessionStorage.removeItem(LS_TOK); } catch (_) { }
  }

  const aktif = () => !!(tok && tok.exp > Date.now());
  const punyaKalender = () => aktif() && String(tok.scope).includes(SC_CAL);
  const token = () => (aktif() ? tok.token : '');

  /* ---------- HTTP ---------- */
  const tidur = ms => new Promise(r => setTimeout(r, ms));

  /** Permintaan ke API Google. Batas kuota (429) dan gangguan sesaat (500/503) dicoba ulang dengan jeda bertambah. */
  async function req(url, opt = {}) {
    if (!aktif()) throw salah('Sesi berakhir. Silakan masuk lagi.', 'LOGIN');
    const headers = { Authorization: 'Bearer ' + tok.token, ...(opt.headers || {}) };
    if (opt.body) headers['Content-Type'] = 'application/json';
    let res;
    for (let i = 0; ; i++) {
      res = await fetch(url, { ...opt, headers });
      if (![429, 500, 503].includes(res.status) || i >= 3) break;
      await tidur(Math.min(8000, 1000 * 2 ** i) + Math.random() * 400);
    }
    if (res.status === 429) throw salah('Layanan Google sedang sibuk. Coba lagi sebentar lagi.');
    if (res.status === 401) { keluar(); throw salah('Sesi berakhir. Silakan masuk lagi.', 'LOGIN'); }
    const txt = await res.text();
    let j = {};
    try { j = txt ? JSON.parse(txt) : {}; } catch (_) { }
    if (!res.ok) {
      const e = salah((j.error && j.error.message) || ('HTTP ' + res.status));
      e.status = res.status;
      throw e;
    }
    return j;
  }

  async function server(action, data = {}) {
    if (!aktif()) throw salah('Sesi berakhir. Silakan masuk lagi.', 'LOGIN');
    const res = await fetch(C.SERVER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // menghindari preflight CORS
      body: JSON.stringify({ action, token: tok.token, ...data }),
    });
    if (!res.ok) throw salah('Server utama tidak bisa dihubungi (HTTP ' + res.status + ')', 'SERVER');
    const j = await res.json();
    if (!j.ok) throw salah(j.error || 'Galat server', j.code);
    return j.data;
  }

  const profil = () => req('https://www.googleapis.com/oauth2/v3/userinfo');

  /* ---------- Ruang kerja di Drive pengguna ---------- */
  async function cekSpreadsheet(id) {
    if (!id) return false;
    try {
      const f = await req(`${DRIVE}/${encodeURIComponent(id)}?fields=id,trashed`);
      return f && f.id && !f.trashed;
    } catch (e) {
      if (e.code === 'LOGIN') throw e;
      return false; // 404/403: dihapus atau bukan milik aplikasi ini
    }
  }

  /** Membuat folder "Sekretaris AI" dan spreadsheet data di Drive pengguna. */
  async function buatRuangKerja(kategoriAwal) {
    const folder = await req(`${DRIVE}?fields=id`, { method: 'POST',
      body: JSON.stringify({ name: 'Sekretaris AI', mimeType: 'application/vnd.google-apps.folder' }) });
    const file = await req(`${DRIVE}?fields=id`, { method: 'POST',
      body: JSON.stringify({ name: 'Sekretaris AI - Data', mimeType: 'application/vnd.google-apps.spreadsheet', parents: [folder.id] }) });
    const id = file.id;
    const meta = await req(`${SHEETS}/${id}?fields=sheets.properties`);
    const sid0 = meta.sheets[0].properties.sheetId;
    await req(`${SHEETS}/${id}:batchUpdate`, { method: 'POST', body: JSON.stringify({ requests: [
      // Kolom dipangkas sesuai kebutuhan agar sel kosong tidak memakan batas jumlah sel per spreadsheet.
      { updateSheetProperties: { properties: { sheetId: sid0, title: 'Instruksi', gridProperties: { frozenRowCount: 1, columnCount: HEADERS.length } },
        fields: 'title,gridProperties.frozenRowCount,gridProperties.columnCount' } },
      { addSheet: { properties: { title: 'Kategori', gridProperties: { frozenRowCount: 1, columnCount: KAT_HEADERS.length, rowCount: 60 } } } },
      { addSheet: { properties: { title: 'Pengaturan', gridProperties: { frozenRowCount: 1, columnCount: 2, rowCount: 20 } } } },
    ] }) });
    await req(`${SHEETS}/${id}/values:batchUpdate`, { method: 'POST', body: JSON.stringify({
      valueInputOption: 'RAW',
      data: [
        { range: 'Instruksi!A1', values: [HEADERS] },
        { range: 'Kategori!A1', values: [KAT_HEADERS, ...kategoriAwal.map(barisKategori)] },
        { range: 'Pengaturan!A1', values: [['kunci', 'nilai'], ...SET_KEYS.map(k => [k, ''])] },
      ],
    }) });
    return { spreadsheetId: id, folderId: folder.id };
  }

  /* ---------- Sheets: data pengguna ---------- */
  const enc = encodeURIComponent;
  const bool = x => x === true || String(x).toUpperCase() === 'TRUE';
  const barisKategori = k => [k.kode, k.nama, k.deskripsi || '', !!k.ke_kalender, !!k.aktif];

  async function bacaSemua(id) {
    const r = await req(`${SHEETS}/${id}/values:batchGet?ranges=${enc('Kategori!A2:E')}&ranges=${enc('Pengaturan!A2:B')}&valueRenderOption=UNFORMATTED_VALUE`);
    const [kat, set] = r.valueRanges.map(v => v.values || []);
    const pengaturan = {};
    set.forEach(([k, v]) => { if (k) pengaturan[String(k)] = String(v == null ? '' : v); });
    return {
      kategori: kat.filter(r => String(r[0] || '').trim()).map(r => ({
        kode: String(r[0]).trim(), nama: String(r[1] || ''), deskripsi: String(r[2] || ''), ke_kalender: bool(r[3]), aktif: bool(r[4]) })),
      pengaturan,
    };
  }

  async function tulisKategori(id, rows) {
    await req(`${SHEETS}/${id}/values/${enc('Kategori!A2:E')}:clear`, { method: 'POST', body: '{}' });
    await req(`${SHEETS}/${id}/values/${enc('Kategori!A1')}?valueInputOption=RAW`, { method: 'PUT',
      body: JSON.stringify({ values: [KAT_HEADERS, ...rows.map(barisKategori)] }) });
  }

  async function tulisPengaturan(id, obj) {
    const keys = [...new Set([...SET_KEYS, ...Object.keys(obj)])];
    await req(`${SHEETS}/${id}/values/${enc('Pengaturan!A1')}?valueInputOption=RAW`, { method: 'PUT',
      body: JSON.stringify({ values: [['kunci', 'nilai'], ...keys.map(k => [k, obj[k] || ''])] }) });
  }

  async function tambahInstruksi(id, rows) {
    await req(`${SHEETS}/${id}/values/${enc('Instruksi!A1')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      { method: 'POST', body: JSON.stringify({ values: rows }) });
  }

  async function bacaInstruksi(id) {
    const r = await req(`${SHEETS}/${id}/values/${enc('Instruksi!A2:N')}?valueRenderOption=FORMATTED_VALUE`);
    return (r.values || []).map((v, n) => {
      const o = { _row: n + 2 };
      HEADERS.forEach((h, i) => o[h] = v[i] == null ? '' : String(v[i]));
      return o;
    }).filter(o => o.id);
  }

  /** Mengubah status memakai nomor baris yang sudah diketahui (cukup baca satu sel untuk memastikan).
   *  Bila baris bergeser (mis. pengguna mengurutkan sheet), cari ulang di kolom id. */
  async function ubahStatus(id, itemId, status, row) {
    let baris = 0;
    if (row) {
      const c = await req(`${SHEETS}/${id}/values/${enc('Instruksi!A' + row)}`);
      if (c.values && c.values[0] && c.values[0][0] === itemId) baris = row;
    }
    if (!baris) {
      const r = await req(`${SHEETS}/${id}/values/${enc('Instruksi!A2:A')}`);
      const idx = (r.values || []).findIndex(v => v[0] === itemId);
      if (idx < 0) throw salah('Butir tidak ditemukan; muat ulang daftar.');
      baris = idx + 2;
    }
    const kol = String.fromCharCode(65 + COL.status);
    await req(`${SHEETS}/${id}/values/${enc(`Instruksi!${kol}${baris}`)}?valueInputOption=RAW`,
      { method: 'PUT', body: JSON.stringify({ values: [[status]] }) });
    return baris;
  }

  /* ---------- Calendar ---------- */
  async function buatAcara(it, asli, namaKategori, zona) {
    const pad = n => String(n).padStart(2, '0');
    const desc = [it.tindak_lanjut && 'Tindak lanjut: ' + it.tindak_lanjut, it.pihak_terkait && 'Pihak terkait: ' + it.pihak_terkait,
      asli && 'Instruksi asli: ' + asli, 'Dicatat oleh Sekretaris AI'].filter(Boolean).join('\n');
    const ev = { summary: `[${namaKategori}] ${it.ringkasan}`, description: desc,
      reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 30 }] } };
    const [y, m, d] = it.tenggat.split('-').map(Number);
    if (it.jam) {
      const [h, mi] = it.jam.split(':').map(Number);
      const s = new Date(y, m - 1, d, h, mi), e = new Date(s.getTime() + 3600e3);
      const f = x => `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}T${pad(x.getHours())}:${pad(x.getMinutes())}:00`;
      ev.start = { dateTime: f(s), timeZone: zona };
      ev.end = { dateTime: f(e), timeZone: zona };
    } else {
      const n = new Date(y, m - 1, d + 1);
      ev.start = { date: it.tenggat };
      ev.end = { date: `${n.getFullYear()}-${pad(n.getMonth() + 1)}-${pad(n.getDate())}` };
    }
    const r = await req('https://www.googleapis.com/calendar/v3/calendars/primary/events', { method: 'POST', body: JSON.stringify(ev) });
    return r.id;
  }

  const urlSpreadsheet = id => `https://docs.google.com/spreadsheets/d/${id}/edit`;

  return { siapGIS, masuk, pulihkan, keluar, aktif, punyaKalender, token, terkonfigurasi, server, profil,
    cekSpreadsheet, buatRuangKerja, bacaSemua, tulisKategori, tulisPengaturan, tambahInstruksi,
    bacaInstruksi, ubahStatus, buatAcara, urlSpreadsheet, HEADERS, COL };
})();
