// Konfigurasi aplikasi — isi oleh pemilik aplikasi sebelum diunggah ke GitHub Pages.
window.SEKRETARIS_CONFIG = {
  // OAuth Client ID (jenis "Web application") dari Google Cloud Console
  CLIENT_ID: '659546726092-6cmeb3rog1koe33rv4gobe1v2tgk62a9.apps.googleusercontent.com',
  // URL Web App server utama (Apps Script, diakhiri /exec)
  SERVER_URL: 'https://script.google.com/macros/s/AKfycbwBqDEcpfyT13LSIHAAV7mTmkuZoY4Vlof8uSuscBrSABIZ2DU7-p59zqtlm6SU1t5bLg/exec',
  // Model Gemini yang dicoba berurutan saat pengguna memakai kunci API sendiri
  GEMINI_MODELS: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-2.5-flash-lite', 'gemini-3.8-flash','gemini-3.6-flash', 'gemini-3-flash', 'gemini-2.5-flash', 'gemini-4-hydrogen'],
};
