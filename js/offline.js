// FASE 136: botón «Volver a intentar» de la página sin conexión
document.getElementById('retry').addEventListener('click', function () { location.reload(); });
window.addEventListener('online', function () { location.reload(); });
