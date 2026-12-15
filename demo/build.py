#!/usr/bin/env python3
"""Builds demo/hiring-demo.html: the real UI (public/app.js, style.css) + an in-browser backend (demo/shim.js), as one static page."""
import re, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
css = (root / 'public/style.css').read_text()
js = (root / 'public/app.js').read_text()
shim = (root / 'demo/shim.js').read_text()
logic = re.sub(r'^export ', '', (root / 'logic.mjs').read_text(), flags=re.M)

# --- CSS: three-state theming + safe gutters ---
light = re.search(r'^:root\{(.*?)\}$', css, re.M).group(1)
dark = re.search(r'@media\(prefers-color-scheme:dark\)\{:root\{(.*?)\}\}', css).group(1)
rest = css.split('\n', 2)[2]
css2 = (f':root{{{light}}}\n@media (prefers-color-scheme:dark){{:root:not([data-theme="light"]){{{dark};color-scheme:dark}}}}\n'
        f':root[data-theme="dark"]{{{dark};color-scheme:dark}}\n' + rest)
css2 = css2.replace('font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;min-height:100vh;display:flex;flex-direction:column',
                    'font:16px/1.55 "IBM Plex Sans",system-ui,-apple-system,"Segoe UI",sans-serif')
css2 += """
header,footer,.demo{padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px))}
main{padding:24px max(16px,env(safe-area-inset-right,0px)) 32px max(16px,env(safe-area-inset-left,0px))}
.card:has(table){overflow-x:auto}.card,.row>*{min-width:0}
.demo{background:var(--tint);border-bottom:1px solid var(--line);padding-block:10px;display:flex;gap:12px;align-items:center;flex-wrap:wrap;font-size:.88rem}
.demo b{font-weight:600}.demo code{background:var(--card);border:1px solid var(--line);border-radius:6px;padding:1px 6px;font-size:.82rem}
.demo button{font:inherit;font-size:.85rem;padding:4px 12px;border-radius:8px;border:1px solid var(--accent);background:var(--accent);color:var(--accent-ink);cursor:pointer;font-weight:600}
"""

# --- JS: replace location.hash routing with in-page routing (artifact URLs cannot carry #/paths) ---
js = js.replace("window.addEventListener('hashchange', route);\n", '')
js = js.replace("const view = document.getElementById('view')", "let HASH = '#/';\nconst go = (h) => { HASH = h; route(); };\ndocument.addEventListener('click', (e) => { const a = e.target.closest('a[href^=\"#/\"]'); if (a) { e.preventDefault(); go(a.getAttribute('href')); } });\nconst view = document.getElementById('view')", 1)
js = re.sub(r"location\.hash = ([^;]+);", r"go(\1);", js)
js = js.replace("const here = location.hash || '#/';", "const here = HASH;")
js = js.replace("(location.hash || '#/').slice(1)", "HASH.slice(1)")
js = js.replace("location.hash === `#/hr/jobs/${job.id}`", "HASH === `#/hr/jobs/${job.id}`")
assert 'location.hash' not in js, 'unconverted hash use'
js += "\nwindow.__demoLogin = async () => { me = await api('/hr/login', 'POST', { email: 'demo@example.com', password: 'demo-password-1' }); go('#/hr'); };\n"

html = f"""<title>AI Hiring Assistant</title>
<meta name="claude:viewport-fit-sides" content="cover">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&display=swap">
<style>
{css2}</style>
<div class="demo"><span><b>Interactive demo.</b> Everything runs in this page and nothing is saved. The people shown are examples. The demo scores with a simple keyword matcher. The real app reads each resume with Gemini or ChatGPT through LangChain.</span>
  <span>HR login: <code>demo@example.com</code> <code>demo-password-1</code></span><button onclick="window.__demoLogin()">Log in as demo HR</button></div>
<header><a class="brand" href="#/">Hiring Assistant</a><nav id="nav"></nav></header>
<main id="view"></main>
<footer id="foot" class="muted small"></footer>
<div id="toast" role="status"></div>
<script>
{logic}
{shim}
</script>
<script type="module">
{js}
</script>
"""
out = root / 'demo/hiring-demo.html'
out.write_text(html)
print('wrote', out, len(html), 'bytes')
