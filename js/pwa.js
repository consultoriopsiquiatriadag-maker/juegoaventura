// FASE 136: registra el service worker para que AeroCalma se pueda instalar como app.
// En desarrollo local (localhost) también se registra, para poder probarlo.
(function () {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('/sw.js').catch(function () {});
  });
})();
