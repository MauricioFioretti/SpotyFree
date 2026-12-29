// Script clásico, aparte de los módulos: si app.js no llega a arrancar, la pantalla no queda muda.
(function () {
  function fail() {
    var text = document.getElementById('boot-text');
    var button = document.getElementById('boot-reload');
    if (!text || !button) return; // la aplicación ya arrancó
    text.textContent = navigator.onLine
      ? 'No se pudo cargar la aplicación. Recargá la página.'
      : 'No hay conexión y la aplicación todavía no quedó guardada en este equipo. Conectate y recargá.';
    button.hidden = false;
    button.onclick = function () { location.reload(); };
  }
  window.addEventListener('error', fail, true);
  window.addEventListener('unhandledrejection', fail);
  window.addEventListener('load', function () { setTimeout(fail, 12000); });
})();
