// Service worker de RonyPDF Móvil.  Guarda la app completa en el celular para que funcione sin
// internet, y recibe los archivos que llegan por el menú Compartir de Android.
// La lista de archivos y la versión las escribe vite.config.ts al construir.
const VERSION = '__VERSION__';
const ARCHIVOS = __ARCHIVOS__;
const CACHE = `ronypdf-${VERSION}`;
const base = (ruta) => new URL(ruta, self.registration.scope).href;

// Sin skipWaiting: una versión nueva entra la próxima vez que se abra la app, para no borrarle los
// archivos a una pantalla que todavía está usando la versión anterior.
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ARCHIVOS.map(base))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((ks) => Promise.all(ks.filter((k) => k.startsWith('ronypdf-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  if (e.request.method === 'POST' && url.pathname.endsWith('/recibir')) {
    e.respondWith(recibir(e.request));
    return;
  }
  if (e.request.method !== 'GET') return;
  if (e.request.mode === 'navigate') {
    e.respondWith(
      caches.match(base('./index.html'), { ignoreVary: true }).then((r) => r || fetch(e.request)),
    );
    return;
  }
  // ignoreVary: Vite pone crossorigin en los <script> y <link>, así que el navegador los pide con la
  // cabecera Origin; si el servidor responde «Vary: Origin», sin esto nunca coincidirían con lo guardado.
  e.respondWith(caches.match(e.request, { ignoreSearch: true, ignoreVary: true }).then((r) => r || fetch(e.request)));
});

// --- archivos compartidos desde otras apps --------------------------------------------------

function abrirBase() {
  return new Promise((ok, mal) => {
    const pedido = indexedDB.open('ronypdf', 1);
    pedido.onupgradeneeded = () => {
      const db = pedido.result;
      if (!db.objectStoreNames.contains('recientes')) db.createObjectStore('recientes', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('entrantes')) db.createObjectStore('entrantes', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('ajustes')) db.createObjectStore('ajustes');
    };
    pedido.onsuccess = () => ok(pedido.result);
    pedido.onerror = () => mal(pedido.error);
  });
}

async function recibir(req) {
  try {
    const datos = await req.formData();
    const archivos = datos.getAll('archivos').filter((f) => f && typeof f !== 'string');
    if (archivos.length) {
      const db = await abrirBase();
      await new Promise((ok, mal) => {
        const tx = db.transaction('entrantes', 'readwrite');
        const st = tx.objectStore('entrantes');
        archivos.forEach((f, i) => {
          st.put({
            id: `${Date.now().toString(36)}-${i}`,
            nombre: f.name || `Archivo ${i + 1}`,
            tipo: f.type || '',
            bytes: f,
            fecha: Date.now() + i,
          });
        });
        tx.oncomplete = ok;
        tx.onerror = () => mal(tx.error);
      });
    }
  } catch (e) {
    console.error('No se pudo recibir el archivo', e);
  }
  return Response.redirect(base('./?recibido=1'), 303);
}
