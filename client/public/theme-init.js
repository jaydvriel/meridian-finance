(function () {
  try {
    var theme = localStorage.getItem('meridian-theme');
    var resolved =
      theme === 'dark' || theme === 'light'
        ? theme
        : theme === 'auto' &&
            window.matchMedia &&
            window.matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light';
    document.documentElement.setAttribute('data-theme', resolved);
    var metaTheme = document.getElementById('meridian-theme-color');
    if (metaTheme) {
      metaTheme.setAttribute('content', resolved === 'dark' ? '#121214' : '#FAF8F5');
    }
    if (localStorage.getItem('meridian-privacy-blur') === 'true') {
      document.documentElement.classList.add('privacy-blur-active');
    }
  } catch (err) {
    document.documentElement.setAttribute('data-theme', 'light');
  }
})();
