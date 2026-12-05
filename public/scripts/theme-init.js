(function () {
  try {
    var saved = localStorage.getItem('theme') || (document.cookie.match(/theme=([^;]+)/) || [])[1];
    var t = saved === 'light' || saved === 'dark'
      ? saved
      : (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
    document.documentElement.classList.remove(t === 'light' ? 'dark' : 'light');
    document.documentElement.classList.add(t);
  } catch (e) {}
})();
