// Loaded first inside the Academy and 1C sandbox. They keep their progress in
// localStorage; here that storage is swapped for the signed-in person's portal
// record, so nothing they do is tied to one computer or mixed with a colleague's.
(function () {
  var app = window.parent !== window && window.parent.__UP_APP__;
  if (!app) { location.replace('../' + location.pathname.split('/').pop().replace('.html', '')); return; }
  var mem = Object.assign(Object.create(null), app.initial);
  var store = {
    getItem: function (k) { return k in mem ? mem[k] : null; },
    setItem: function (k, v) { mem[k] = String(v); app.changed(k, mem[k]); },
    removeItem: function (k) { delete mem[k]; },
    clear: function () { mem = Object.create(null); },
    key: function (i) { return Object.keys(mem)[i] || null; },
    get length() { return Object.keys(mem).length; }
  };
  Object.defineProperty(window, 'localStorage', { configurable: true, get: function () { return store; } });
})();
