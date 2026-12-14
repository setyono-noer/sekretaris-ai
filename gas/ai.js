/* Sekretaris AI — logika AI: prompt, skema, normalisasi, dan pemanggilan Gemini langsung. */
'use strict';

window.AI = (() => {
  const JENIS = ['tugas', 'agenda', 'pengingat', 'catatan'];
  const PRIORITAS = ['tinggi', 'sedang', 'rendah'];
  const STATUS = ['baru', 'proses', 'selesai', 'batal'];
  const HARI = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  const MAKS_KATEGORI = 30;

  /** Template kategori siap pakai; pengguna bebas mengubahnya. */
  const T = (kode, nama, deskripsi, ke_kalender = true) => ({ kode, nama, deskripsi, ke_kalender, aktif: true });
  const TEMPLATE = {
    umum: { nama: 'Umum', kategori: [
      T('PEKERJAAN', 'Pekerjaan & Tugas', 'Tugas kantor, kuliah, atau usaha; laporan; tenggat pekerjaan'),
      T('RAPAT', 'Rapat & Janji Temu', 'Rapat, pertemuan, janji temu, acara, undangan'),
      T('KEUANGAN', 'Keuangan & Tagihan', 'Pembayaran, tagihan, transfer, belanja, pajak, cicilan'),
      T('RUMAH', 'Rumah & Keluarga', 'Urusan rumah tangga, anak, keluarga, perbaikan rumah, belanja harian'),
      T('PRIBADI', 'Pribadi', 'Hobi, belajar, olahraga, ibadah, dan urusan pribadi lain'),
      T('LAINNYA', 'Lainnya', 'Instruksi yang tidak cocok dengan kategori lain'),
    ]},
    mahasiswa: { nama: 'Mahasiswa', kategori: [
      T('KULIAH', 'Kuliah & Tugas', 'Jadwal kuliah, tugas, kuis, ujian, praktikum'),
      T('SKRIPSI', 'Skripsi & Penelitian', 'Bimbingan, revisi, pengumpulan data, seminar'),
      T('ORGANISASI', 'Organisasi', 'Rapat organisasi, kepanitiaan, kegiatan kampus'),
      T('ADMINISTRASI', 'Administrasi Kampus', 'UKT, KRS, beasiswa, surat, berkas'),
      T('PRIBADI', 'Pribadi', 'Urusan pribadi, keluarga, hobi'),
    ]},
    usaha: { nama: 'Usaha kecil', kategori: [
      T('PESANAN', 'Pesanan Pelanggan', 'Pesanan masuk, pengiriman, permintaan khusus pelanggan'),
      T('STOK', 'Stok & Bahan', 'Belanja bahan baku, stok habis, pemasok'),
      T('KEUANGAN', 'Keuangan', 'Pembayaran, piutang, tagihan, setoran, pajak'),
      T('PROMOSI', 'Promosi', 'Konten media sosial, diskon, kerja sama'),
      T('OPERASIONAL', 'Operasional', 'Karyawan, peralatan, perizinan, perbaikan'),
      T('PRIBADI', 'Pribadi', 'Urusan pribadi dan keluarga'),
    ]},
    dosen: { nama: 'Dosen', kategori: [
      T('AJAR', 'Pengajaran', 'Perkuliahan, materi, tugas mahasiswa, nilai, bimbingan skripsi, ujian'),
      T('RISET', 'Penelitian & Publikasi', 'Penelitian, penulisan artikel, jurnal, review, hibah, konferensi'),
      T('ABDIMAS', 'Pengabdian', 'Pengabdian kepada masyarakat, pelatihan, narasumber kegiatan eksternal'),
      T('ADMIN', 'Administrasi & Penugasan', 'Akreditasi, laporan kinerja, surat, SK, borang, tugas dari pimpinan'),
      T('RAPAT', 'Rapat & Koordinasi', 'Rapat, pertemuan, koordinasi tim, undangan acara'),
      T('PRIBADI', 'Pribadi', 'Urusan pribadi atau keluarga', false),
    ]},
  };

  const pad = n => String(n).padStart(2, '0');
  const tglLokal = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const jamLokal = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const tz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Jakarta'; } catch (_) { return 'Asia/Jakarta'; } };

  function sysPrompt(kat, profil) {
    const now = new Date();
    const kal = [];
    for (let i = 0; i < 14; i++) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
      kal.push(`${HARI[d.getDay()]} ${tglLokal(d)}${i === 0 ? ' (hari ini)' : ''}`);
    }
    return [
      'Anda adalah sekretaris pribadi. Tugas Anda: membaca instruksi (teks atau rekaman suara), memecahnya menjadi satu atau beberapa butir, lalu mengklasifikasikan setiap butir ke kategori yang ditetapkan pengguna.',
      profil ? 'Tentang pengguna (gunakan sebagai konteks): ' + profil : 'Profil pengguna tidak diisi; jangan berasumsi tentang pekerjaannya.',
      `Waktu sekarang: ${tglLokal(now)} ${jamLokal(now)} (zona waktu ${tz()}).`,
      'Kalender 14 hari ke depan (gunakan untuk mengubah "besok", "lusa", "Jumat", "Senin depan" menjadi tanggal):',
      kal.join('\n'),
      'Kategori milik pengguna (pilih kode yang paling sesuai berdasarkan nama dan keterangannya):',
      kat.map(k => `- ${k.kode}: ${k.nama}${k.deskripsi ? ' — ' + k.deskripsi : ''}`).join('\n'),
      'Aturan:',
      '1. Jika instruksi berisi beberapa hal berbeda, pecah menjadi beberapa butir. Jangan menggabungkan dua pekerjaan dalam satu butir.',
      '2. kategori: pilih dari daftar di atas saja. Jika tidak ada yang benar-benar cocok, pilih kategori yang paling umum (misalnya yang bernama Lainnya atau Pribadi bila ada).',
      '3. jenis: "agenda" = kegiatan pada waktu tertentu (rapat, kelas, janji temu, acara); "tugas" = pekerjaan yang harus diselesaikan; "pengingat" = hal yang perlu diingatkan pada waktu tertentu; "catatan" = informasi untuk disimpan tanpa tindakan.',
      '4. prioritas: "tinggi" jika mendesak, tenggat ≤ 2 hari, atau dari atasan/pihak penting; "rendah" jika tanpa tenggat dan tidak mendesak; selain itu "sedang".',
      '5. tenggat (YYYY-MM-DD) dan jam (HH:mm, 24 jam) diisi HANYA jika disebutkan atau dapat disimpulkan dengan jelas. Jika tidak, isi string kosong. Jangan mengarang tanggal atau jam.',
      '6. ringkasan: kalimat perintah singkat, maksimal 12 kata. Contoh: "Bayar tagihan listrik bulan ini".',
      '7. tindak_lanjut: langkah konkret berikutnya bila ada; boleh kosong.',
      '8. pihak_terkait: nama orang/unit yang disebut; boleh kosong.',
      '9. transkrip: teks instruksi persis seperti diucapkan/ditulis, hanya dirapikan tanda bacanya.',
    ].join('\n');
  }

  function schema(kat) {
    const S = { type: 'STRING' };
    return {
      type: 'OBJECT',
      properties: {
        transkrip: S,
        items: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              ringkasan: S,
              kategori: { type: 'STRING', enum: kat.map(k => k.kode) },
              jenis: { type: 'STRING', enum: JENIS },
              prioritas: { type: 'STRING', enum: PRIORITAS },
              tenggat: S, jam: S, pihak_terkait: S, tindak_lanjut: S,
            },
            required: ['ringkasan', 'kategori', 'jenis', 'prioritas', 'tenggat', 'jam', 'pihak_terkait', 'tindak_lanjut'],
          },
        },
      },
      required: ['transkrip', 'items'],
    };
  }

  /** Satu badan permintaan yang sama dipakai untuk kunci pengguna maupun server masa coba. */
  function buatBody({ teks, audio }, kat, profil) {
    if (!kat.length) throw new Error('Belum ada kategori aktif. Tambahkan di tab Kategori.');
    const parts = [];
    if (audio && audio.data) {
      parts.push({ inlineData: { mimeType: audio.mimeType || 'audio/wav', data: audio.data } });
      parts.push({ text: 'Transkripsikan rekaman suara di atas (bahasa Indonesia), lalu olah sebagai instruksi.' +
        (teks ? '\nCatatan tambahan tertulis: ' + teks : '') });
    } else if (teks) {
      parts.push({ text: 'Instruksi:\n' + teks });
    } else {
      throw new Error('Instruksi kosong');
    }
    return {
      systemInstruction: { parts: [{ text: sysPrompt(kat, profil) }] },
      contents: [{ role: 'user', parts }],
      generationConfig: { temperature: 0.2, responseMimeType: 'application/json', responseSchema: schema(kat) },
    };
  }

  /** Memanggil Gemini langsung dari browser dengan kunci API milik pengguna. */
  async function langsung(body, key, models) {
    let lastErr = '';
    for (const m of models) {
      let res;
      try {
        res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body),
        });
      } catch (e) { lastErr = 'Tidak bisa menghubungi Gemini'; continue; }
      const txt = await res.text();
      if (res.ok) {
        const j = JSON.parse(txt);
        const c = j.candidates && j.candidates[0];
        const t = c && c.content && c.content.parts ? c.content.parts.map(x => x.text || '').join('') : '';
        if (!t) { lastErr = m + ': respons kosong'; continue; }
        return { hasil: JSON.parse(t), model: m };
      }
      let msg = txt.slice(0, 200);
      try { msg = JSON.parse(txt).error.message; } catch (_) { }
      if (res.status === 400 && /API key/i.test(msg)) { const e = new Error('Kunci API Gemini tidak valid. Periksa di Pengaturan.'); e.code = 'KUNCI'; throw e; }
      lastErr = `${m}: ${msg}`;
      if (![404, 429, 500, 503].includes(res.status)) break;
    }
    throw new Error('Gemini gagal — ' + lastErr);
  }

  /** Mengecek kunci API tanpa memakai kuota pembuatan konten. */
  async function cekKunci(key) {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', { headers: { 'x-goog-api-key': key } });
    return res.ok;
  }

  function normalisasi(it, kat) {
    it = it || {};
    const kodes = kat.map(k => k.kode);
    const pick = (v, list, def) => list.includes(String(v)) ? String(v) : def;
    const s = v => String(v == null ? '' : v).trim();
    const tenggat = s(it.tenggat), jam = s(it.jam);
    return {
      ringkasan: s(it.ringkasan).slice(0, 300) || '(tanpa ringkasan)',
      kategori: pick(it.kategori, kodes, kodes.includes('LAINNYA') ? 'LAINNYA' : (kodes[kodes.length - 1] || '')),
      jenis: pick(it.jenis, JENIS, 'tugas'),
      prioritas: pick(it.prioritas, PRIORITAS, 'sedang'),
      tenggat: /^\d{4}-\d{2}-\d{2}$/.test(tenggat) ? tenggat : '',
      jam: /^\d{2}:\d{2}$/.test(jam) ? jam : '',
      pihak_terkait: s(it.pihak_terkait).slice(0, 200),
      tindak_lanjut: s(it.tindak_lanjut).slice(0, 500),
    };
  }

  /** Membuat kode kategori dari nama: "Rumah & Keluarga" → "RUMAH_KELUARGA". */
  function buatKode(nama) {
    const k = String(nama).toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);
    return k || 'KATEGORI';
  }

  /** Validasi dan rapikan daftar kategori sebelum ditulis ke spreadsheet. */
  function rapikanKategori(list) {
    if (list.length > MAKS_KATEGORI) throw new Error(`Maksimal ${MAKS_KATEGORI} kategori`);
    const dipakai = {};
    const rows = [];
    list.forEach(k => {
      const nama = String(k.nama || '').trim().slice(0, 60);
      if (!nama) return;
      let kode = String(k.kode || '').trim().toUpperCase();
      if (!/^[A-Z0-9_]{1,24}$/.test(kode)) kode = buatKode(nama);
      let unik = kode, n = 2;
      while (dipakai[unik]) unik = kode.slice(0, 21) + '_' + n++;
      dipakai[unik] = true;
      rows.push({ kode: unik, nama, deskripsi: String(k.deskripsi || '').trim().slice(0, 300),
        ke_kalender: k.ke_kalender !== false, aktif: k.aktif !== false });
    });
    if (!rows.some(r => r.aktif)) throw new Error('Minimal satu kategori harus aktif');
    return rows;
  }

  return { JENIS, PRIORITAS, STATUS, TEMPLATE, buatBody, langsung, cekKunci, normalisasi, rapikanKategori,
    buatKode, tglLokal, jamLokal, tz };
})();
