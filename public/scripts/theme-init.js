(function () {
  try {
    var t = localStorage.getItem('theme') || (document.cookie.match(/theme=([^;]+)/) || [])[1] || 'dark';
    if (t === 'light') {
      document.documentElement.classList.remove('dark');
      document.documentElement.classList.add('light');
    } else {
      document.documentElement.classList.remove('light');
      document.documentElement.classList.add('dark');
    }
  } catch (e) {}
})();
