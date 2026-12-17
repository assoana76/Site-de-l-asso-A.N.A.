/* Loupe : affiche une image en plein écran (articles de presse).
   Un clic sur l'image passe en taille réelle pour lire le texte ; on se déplace en faisant défiler.
   Utilisation : <button data-loupe="/api/photos/…" data-loupe-alt="…">  ou  ANA_loupe(url, alt) */
(function () {
  var style = document.createElement('style');
  style.textContent =
    '#loupe{border:0;padding:0;margin:0;width:100vw;height:100vh;max-width:none;max-height:none;background:#111}' +
    '#loupe::backdrop{background:rgba(0,0,0,.85)}' +
    '#loupe .zone{position:absolute;inset:0;overflow:auto;display:grid;place-items:center;-webkit-overflow-scrolling:touch}' +
    '#loupe img{max-width:100vw;max-height:100vh;cursor:zoom-in;display:block;background:#fff}' +
    '#loupe.zoom .zone{place-items:start}' +
    '#loupe.zoom img{max-width:none;max-height:none;cursor:zoom-out}' +
    '#loupe .barre{position:fixed;top:12px;right:12px;display:flex;gap:8px;z-index:2}' +
    '#loupe .barre button,#loupe .barre a{border:0;border-radius:999px;background:rgba(255,255,255,.92);color:#4b136f;font:800 15px/1 Nunito,system-ui,sans-serif;padding:10px 16px;cursor:pointer;text-decoration:none}' +
    '#loupe .barre button:focus-visible,#loupe .barre a:focus-visible{outline:3px solid #CD4AC1;outline-offset:2px}' +
    '#loupe .aide{position:fixed;left:50%;bottom:14px;transform:translateX(-50%);background:rgba(0,0,0,.6);color:#fff;font:700 13px/1.3 Nunito,system-ui,sans-serif;padding:6px 12px;border-radius:999px;pointer-events:none}';
  document.head.appendChild(style);

  var dlg = null;
  function ouvrir(url, alt) {
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'loupe';
      dlg.setAttribute('aria-label', "Article agrandi");
      dlg.innerHTML =
        '<div class="zone"><img alt=""></div>' +
        '<div class="barre"><button type="button" class="z">🔍 Zoom</button><a class="o" target="_blank" rel="noopener">Ouvrir l\'image</a><button type="button" class="f">✕ Fermer</button></div>' +
        '<div class="aide">Cliquez sur l\'article pour zoomer, faites défiler pour le parcourir</div>';
      document.body.appendChild(dlg);
      var img = dlg.querySelector('img');
      var basculer = function (e) {
        var zone = dlg.querySelector('.zone');
        var zoom = !dlg.classList.contains('zoom');
        // Garde sous le doigt (ou la souris) l'endroit cliqué
        var r = img.getBoundingClientRect();
        var fx = e && e.clientX ? (e.clientX - r.left) / r.width : 0.5;
        var fy = e && e.clientY ? (e.clientY - r.top) / r.height : 0.2;
        dlg.classList.toggle('zoom', zoom);
        dlg.querySelector('.z').textContent = zoom ? '🔍 Vue entière' : '🔍 Zoom';
        if (zoom) {
          var w = Math.max(img.naturalWidth, zone.clientWidth * 1.6);
          img.style.width = w + 'px';
          requestAnimationFrame(function () {
            zone.scrollLeft = fx * img.offsetWidth - zone.clientWidth / 2;
            zone.scrollTop = fy * img.offsetHeight - zone.clientHeight / 2;
          });
        } else img.style.width = '';
      };
      img.addEventListener('click', basculer);
      dlg.querySelector('.z').addEventListener('click', function () { basculer(null); });
      dlg.querySelector('.f').addEventListener('click', function () { dlg.close(); });
      dlg.addEventListener('close', function () { dlg.classList.remove('zoom'); img.style.width = ''; });
    }
    var im = dlg.querySelector('img');
    im.src = url;
    im.alt = alt || '';
    dlg.querySelector('.o').href = url;
    dlg.showModal();
    dlg.querySelector('.f').focus();
  }
  window.ANA_loupe = ouvrir;
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-loupe]');
    if (!b) return;
    e.preventDefault();
    ouvrir(b.getAttribute('data-loupe'), b.getAttribute('data-loupe-alt'));
  });
})();
