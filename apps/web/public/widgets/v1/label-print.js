/* GoTurtle printable label page: wires the Print button (the page's CSP forbids inline scripts). */
(function () {
  'use strict';
  var button = document.getElementById('gt-print');
  if (button) {
    button.addEventListener('click', function () {
      window.print();
    });
  }
})();
