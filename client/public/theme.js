// Apply the saved theme before first paint (external file so a strict CSP can block inline scripts).
// Light is the default; dark only when the user chose it.
try {
  var t = localStorage.getItem('theme');
  if (t === 'dark') document.documentElement.classList.add('dark');
} catch (e) {}
