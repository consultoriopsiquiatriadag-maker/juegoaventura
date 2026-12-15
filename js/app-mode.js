// FASE 137: detecta si AeroCalma se abrió desde la app de Google Play.
// Google Play no permite pedir pagos ni aportes por fuera de su sistema de cobro,
// así que dentro de esa app se oculta el aporte voluntario (Mercado Pago).
// La app de Play se reconoce porque:
//   - abre con ?origen=play (dirección de inicio configurada al generar el paquete), o
//   - el navegador informa que la abrió una app Android (referrer android-app://).
// Se recuerda sólo durante la sesión (sessionStorage): si la misma persona abre
// el sitio en Chrome, el aporte sigue visible ahí.
(function () {
  var esPlay = false;
  try {
    var origen = new URLSearchParams(location.search).get('origen');
    if (origen === 'play' || (document.referrer || '').indexOf('android-app://') === 0) {
      sessionStorage.setItem('aerocalma_play', '1');
    }
    esPlay = sessionStorage.getItem('aerocalma_play') === '1';
  } catch (e) {}
  window.AERO_PLAY_APP = esPlay;
  if (esPlay) document.documentElement.classList.add('play-app');
})();
