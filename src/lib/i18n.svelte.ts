/** Page texts in Indonesian and English. */

const id = {
  title: 'Kirim file lewat QR',
  tagline: 'File berpindah dari layar ke kamera. Tanpa internet, tanpa kabel, tanpa server.',
  send: 'Kirim',
  sendHint: 'Pilih file, layar ini menampilkan QR yang terus berganti.',
  receive: 'Terima',
  receiveHint: 'Arahkan kamera ke layar pengirim sampai selesai.',
  back: 'Kembali',
  language: 'English',
  privacy: 'File hanya dibaca di perangkat ini. Halaman ini tidak bisa mengirimnya ke internet.',
  offline: 'Setelah dibuka sekali, halaman ini tetap jalan tanpa internet.',

  pick: 'Pilih file',
  drop: 'atau letakkan file di sini',
  limit: 'File dikecilkan otomatis. Batasnya 10 MB setelah dikecilkan.',
  tooLarge: 'File ini {size}. Yang bisa dikecilkan paling besar 50 MB.',
  tooLargeSent: 'Setelah dikecilkan, file ini masih {size}. Batasnya 10 MB.',
  preparing: 'Mengecilkan dan memeriksa {name}',
  shrunk: 'dikecilkan jadi {size}',
  prepareFailed: 'File ini tidak bisa disiapkan. Pilih file lagi untuk mencoba ulang.',
  openOnPhone: 'Buka halaman terima di perangkat lain',
  openOnPhoneHint: 'Scan QR ini dengan kamera biasa.',
  speed: 'Kecepatan',
  speeds: ['Paling aman', 'Aman', 'Normal', 'Cepat', 'Turbo, kamera 60 fps', 'Maksimal, kamera 4K'],
  estimate: 'Paling cepat {time}',
  rate: '{rate}/dtk',
  pause: 'Jeda',
  resume: 'Lanjutkan',
  stop: 'Berhenti',
  fullscreen: 'Layar penuh',
  sendTip: 'Terangkan layar. Kalau penerima tersendat, turunkan kecepatan. Progres penerima tetap tersimpan.',
  tooSmall: 'Layar ini kecil untuk kecepatan ini. Pakai layar penuh atau turunkan satu tingkat.',
  flicker: 'Layar akan berkedip cepat.',
  needsUpdate: 'Nama file tidak muncul di penerima? Tutup halaman itu, lalu buka lagi dengan internet.',

  openCamera: 'Buka kamera',
  opening: 'Membuka kamera',
  camera: 'Kamera',
  cameraFast: '1080p, sampai 60 fps',
  cameraDetail: '4K, untuk kecepatan maksimal',
  unfinished: 'Belum selesai',
  unfinishedHint: 'Buka kamera dan arahkan lagi ke file yang sama. Transfer lanjut dari sini.',
  unnamed: 'File tanpa nama',
  remove: 'Hapus',
  received: 'diterima',
  left: 'sisa sekitar {time}',
  restored: 'Lanjut dari {percent}% yang sudah tersimpan',
  waitingInfo: 'Membaca nama file',
  rebuilding: 'Menyusun, membuka dan memeriksa file',
  advice: {
    aim: 'Arahkan kamera sampai semua QR masuk bingkai.',
    partial: 'Sebagian QR tidak terbaca. Mundur sedikit atau luruskan kamera.',
    slower: 'Banyak QR terlewat. Tahan lebih diam, atau turunkan kecepatan di layar pengirim.',
    faster: 'Semua QR terbaca jelas. Kecepatan di layar pengirim boleh dinaikkan.',
    good: 'Terbaca baik. Tahan posisi ini.',
  },
  otherTransfer: 'QR dari file lain terlihat. File ini tetap dilanjutkan.',
  damaged: 'File yang tersusun tidak cocok dengan aslinya, jadi dibuang. Transfer dimulai ulang.',
  done: 'File diterima utuh',
  verified: 'Isinya sama persis dengan file asli (SHA-256 cocok).',
  doneIn: '{size} dalam {time}, rata-rata {rate}/dtk',
  save: 'Simpan file',
  share: 'Bagikan',
  another: 'Terima file lain',
  retry: 'Coba lagi',
  errors: {
    denied: 'Kamera belum diizinkan. Izinkan kamera untuk halaman ini di pengaturan browser, lalu coba lagi.',
    missing: 'Tidak ada kamera di perangkat ini.',
    busy: 'Kamera sedang dipakai aplikasi lain. Tutup aplikasi itu, lalu coba lagi.',
    insecure: 'Browser hanya membuka kamera di alamat HTTPS.',
    unknown: 'Kamera tidak bisa dibuka. Muat ulang halaman, lalu coba lagi.',
    scanner: 'Pembaca QR tidak bisa dijalankan di browser ini. Perbarui browser, lalu coba lagi.',
    tooNew: 'Pengirim memakai versi halaman yang lebih baru. Tutup halaman ini, lalu buka lagi dengan internet.',
  },
};

type Texts = typeof id;

const en: Texts = {
  title: 'Send files by QR',
  tagline: 'Files travel from a screen to a camera. No internet, no cable, no server.',
  send: 'Send',
  sendHint: 'Pick a file and this screen shows a stream of QR codes.',
  receive: 'Receive',
  receiveHint: 'Point the camera at the sending screen until it is done.',
  back: 'Back',
  language: 'Indonesia',
  privacy: 'Files are only read on this device. This page cannot send them to the internet.',
  offline: 'Once opened, this page keeps working without internet.',

  pick: 'Pick a file',
  drop: 'or drop one here',
  limit: 'Files are made smaller first. The limit is 10 MB after that.',
  tooLarge: 'This file is {size}. At most 50 MB can be made smaller.',
  tooLargeSent: 'This file is still {size} after being made smaller. The limit is 10 MB.',
  preparing: 'Making {name} smaller and checking it',
  shrunk: 'made smaller to {size}',
  prepareFailed: 'This file could not be prepared. Pick it again to retry.',
  openOnPhone: 'Open the receive page on the other device',
  openOnPhoneHint: 'Scan this code with the normal camera app.',
  speed: 'Speed',
  speeds: ['Safest', 'Safe', 'Normal', 'Fast', 'Turbo, 60 fps camera', 'Maximum, 4K camera'],
  estimate: '{time} at best',
  rate: '{rate}/s',
  pause: 'Pause',
  resume: 'Resume',
  stop: 'Stop',
  fullscreen: 'Full screen',
  sendTip: 'Turn the brightness up. If the receiver struggles, lower the speed. It keeps its progress.',
  tooSmall: 'This screen is small for this speed. Use full screen or go one step slower.',
  flicker: 'The screen will flicker quickly.',
  needsUpdate: 'No file name on the receiver? Close that page and open it again with internet.',

  openCamera: 'Open camera',
  opening: 'Opening the camera',
  camera: 'Camera',
  cameraFast: '1080p, up to 60 fps',
  cameraDetail: '4K, for maximum speed',
  unfinished: 'Unfinished',
  unfinishedHint: 'Open the camera and point it at the same file again. The transfer continues from here.',
  unnamed: 'Unnamed file',
  remove: 'Delete',
  received: 'received',
  left: 'about {time} left',
  restored: 'Continuing from the {percent}% saved earlier',
  waitingInfo: 'Reading the file name',
  rebuilding: 'Rebuilding, unpacking and checking the file',
  advice: {
    aim: 'Move the camera until every code is in the frame.',
    partial: 'Some codes are not being read. Step back a little or straighten the camera.',
    slower: 'Many codes are being missed. Hold steadier, or lower the speed on the sending screen.',
    faster: 'Every code is read clearly. You can raise the speed on the sending screen.',
    good: 'Reading well. Hold this position.',
  },
  otherTransfer: 'Codes from another file are in view. This file continues.',
  damaged: 'The rebuilt file did not match the original, so it was discarded. The transfer starts over.',
  done: 'File received intact',
  verified: 'Its contents match the original exactly (SHA-256).',
  doneIn: '{size} in {time}, {rate}/s on average',
  save: 'Save file',
  share: 'Share',
  another: 'Receive another file',
  retry: 'Try again',
  errors: {
    denied: 'The camera is blocked. Allow it for this page in the browser settings, then try again.',
    missing: 'This device has no camera.',
    busy: 'Another app is using the camera. Close it, then try again.',
    insecure: 'Browsers only open the camera on HTTPS addresses.',
    unknown: 'The camera could not be opened. Reload the page, then try again.',
    scanner: 'The QR reader cannot run in this browser. Update the browser, then try again.',
    tooNew: 'The sender uses a newer version of this page. Close this page and open it again with internet.',
  },
};

const STORAGE_KEY = 'language';
const texts = { id, en };
type Language = keyof typeof texts;

function initialLanguage(): Language {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'id' || saved === 'en') return saved;
  } catch {
    // Storage may be blocked, the browser language is good enough.
  }
  return navigator.language.toLowerCase().startsWith('id') ? 'id' : 'en';
}

let language = $state<Language>(initialLanguage());

export const i18n = {
  get t(): Texts {
    return texts[language];
  },
  get language(): Language {
    return language;
  },
  toggle(): void {
    language = language === 'id' ? 'en' : 'id';
    try {
      localStorage.setItem(STORAGE_KEY, language);
    } catch {
      // The choice then lasts until the page is closed.
    }
  },
};

export function fill(text: string, values: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key]));
}

export function formatBytes(bytes: number): string {
  const [value, unit] =
    bytes >= 1024 * 1024 ? [bytes / 1024 / 1024, 'MB'] : bytes >= 1024 ? [bytes / 1024, 'KB'] : [bytes, 'B'];
  const digits = unit === 'MB' && value < 100 ? 1 : 0;
  return `${value.toLocaleString(language, { maximumFractionDigits: digits })} ${unit}`;
}

export function formatTime(seconds: number): string {
  const whole = Math.max(1, Math.round(seconds));
  const [minute, second] = language === 'id' ? ['mnt', 'dtk'] : ['min', 's'];
  if (whole < 60) return `${whole} ${second}`;
  const rest = whole % 60;
  return `${Math.floor(whole / 60)} ${minute}${rest ? ` ${rest} ${second}` : ''}`;
}
