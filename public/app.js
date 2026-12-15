// Single-page UI (hash routes). All server data is inserted with textContent / text nodes, never innerHTML.
const view = document.getElementById('view'), nav = document.getElementById('nav');
let me = null, meta = null, pollTimer = null;

const h = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v; else if (k.startsWith('on')) e[k] = v; else if (k in e) e[k] = v; else e.setAttribute(k, v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
};
// replaceChildren that accepts nested arrays, strings and falsy values (like h() does)
const fill = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter((c) => c != null && c !== false && c !== '').map((c) => (c.nodeType ? c : document.createTextNode(String(c)))));
const api = async (path, method = 'GET', body) => {
  const res = await fetch('/api' + path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || `Request failed (${res.status})`); e.status = res.status; throw e; }
  return data;
};
let toastTimer;
const toast = (msg) => { const t = document.getElementById('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 3500); };
const fmtDate = (s) => new Date(s).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const LABEL = { submitted: 'Submitted', in_review: 'In review', shortlisted: 'Shortlisted', interview: 'Interview', rejected: 'Not selected', hired: 'Hired' };
const CRITERIA = { skills: 'Key skills', experience: 'Experience', education: 'Education', extras: 'Projects, certificates, other' };
const DEGREE = { none: 'No degree', high_school: 'High school', diploma: 'Diploma', bachelor: "Bachelor's", master: "Master's", doctorate: 'Doctorate' };
const scoreColor = (n) => (n >= 70 ? 'var(--good)' : n >= 40 ? 'var(--mid)' : 'var(--bad)');
const busy = (btn, on, label) => { btn.disabled = on; if (label) btn.textContent = on ? 'Please wait…' : label; };
const field = (label, input, hint) => h('label', {}, label, input, hint && h('div', { class: 'hint' }, hint));
// four % inputs for the score weights, with a live total that must reach 100
function weightInputs(start) {
  const ins = Object.fromEntries(Object.keys(CRITERIA).map((k) => [k, h('input', { type: 'number', min: 0, max: 100, step: 1, required: true, value: start[k] })]));
  const sum = () => Object.values(ins).reduce((t, i) => t + Number(i.value || 0), 0), total = h('div', { class: 'small' });
  const upd = () => { const s = sum(); total.textContent = s === 100 ? 'Total: 100%' : `Total: ${s}% (must add up to 100)`; total.style.color = s === 100 ? '' : 'var(--bad)'; };
  Object.values(ins).forEach((i) => { i.oninput = upd; }); upd();
  return { el: [h('div', { class: 'grid4' }, Object.entries(ins).map(([k, i]) => field(`${CRITERIA[k]} (%)`, i))), total],
    value: () => Object.fromEntries(Object.entries(ins).map(([k, i]) => [k, Number(i.value)])), ok: () => sum() === 100 };
}
const LANG = { en: 'English', th: 'Thai' };
const langSelect = (none, value) => h('select', {}, h('option', { value: '' }, none), Object.entries(LANG).map(([k, v]) => h('option', { value: k, selected: value === k }, v)));
const langFields = (job) => { const sum = langSelect('Same as the resume', job?.summaryLanguage), res = langSelect('No preference', job?.resumeLanguage);
  return { el: h('div', { class: 'grid2' }, field('AI summary language', sum, 'New applications get their summary in this language.'), field('Resume language (note for candidates)', res, 'Shown on the apply page as a request. Resumes in other languages are still accepted.')),
    value: () => ({ summaryLanguage: sum.value || null, resumeLanguage: res.value || null }) }; };
const jobWeights = (job) => job?.weights || meta?.scoreWeights || { skills: 40, experience: 35, education: 10, extras: 15 };

async function readFileBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader(); r.onerror = () => reject(new Error('Could not read the file'));
    r.onload = () => resolve(String(r.result).split(',')[1] || ''); r.readAsDataURL(file);
  });
}
// PDFs are parsed in the browser with pdf.js (loaded on demand); .docx/.txt are parsed on the server.
async function pdfText(file) {
  const base = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/';
  const pdfjs = await import(base + 'pdf.min.mjs'); pdfjs.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.mjs';
  const pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  let text = '';
  for (let p = 1; p <= pdf.numPages; p++) text += (await (await pdf.getPage(p)).getTextContent()).items.map((i) => i.str).join(' ') + '\n';
  return text.trim();
}

// ---------------- navigation ----------------
function renderNav() {
  const here = location.hash || '#/';
  const link = (href, text) => h('a', { href, class: here === href ? 'on' : '' }, text);
  fill(nav, link('#/', 'Jobs'), link('#/status', 'Check status'),
    ...(me ? [link('#/hr', 'HR dashboard'), h('button', { onclick: async () => { await api('/hr/logout', 'POST', {}); me = null; location.hash = '#/'; route(); } }, `Log out (${me.name})`)] : [link('#/hr/login', 'HR login')]));
}
function renderFooter(path) { // technical details are for HR, not candidates
  document.getElementById('foot').textContent = me && meta && path.startsWith('/hr')
    ? `AI: ${meta.mode === 'mock' ? 'keyword fallback (no API key set)' : meta.modelId} · data: ${meta.storage} · resumes: ${meta.files}` : '';
}

// ---------------- candidate pages ----------------
// first paragraph of a job description, cut at a word boundary
const firstPara = (t, n = 180) => { const p = t.trim().split('\n')[0].trim(); return p.length > n ? p.slice(0, n).replace(/\s+\S*$/, '') + '…' : p; };
async function pageJobs() {
  const jobs = await api('/public/jobs');
  fill(view, h('h1', {}, 'Open positions'), h('p', { class: 'muted' }, 'Pick a job, upload your resume, and track your application with a code we give you.'),
    jobs.length ? jobs.map((j) => h('a', { class: 'card', href: `#/jobs/${j.id}` },
      h('div', { class: 'row spread' }, h('div', {}, h('strong', {}, j.title), h('div', { class: 'muted small' }, j.company)), h('span', { class: 'btn' }, 'Apply')),
      h('p', { class: 'small', style: 'margin:8px 0 0' }, firstPara(j.description)))) : h('p', { class: 'muted' }, 'No open positions right now.'));
}

const maxUpload = () => meta?.maxUploadBytes || 5_000_000;
const mb = (n) => Math.floor(n / 100_000) / 10;
async function pageApply(id) {
  const job = await api(`/public/jobs/${id}`);
  const name = h('input', { name: 'name', required: true, maxLength: 200, autocomplete: 'name' });
  const email = h('input', { name: 'email', type: 'email', required: true, maxLength: 254, autocomplete: 'email' });
  const file = h('input', { type: 'file', accept: '.pdf,.docx,.txt' });
  const text = h('textarea', { rows: 8, maxLength: 60000, placeholder: 'Or paste your resume text here' });
  const btn = h('button', { class: 'primary' }, 'Submit application');
  const form = h('form', { class: 'card', onsubmit: async (e) => {
    e.preventDefault(); busy(btn, true, 'Submit application');
    try {
      const body = { name: name.value, email: email.value, resumeText: text.value };
      const f = file.files[0];
      if (f) {
        if (f.size > maxUpload()) throw new Error(`File is larger than ${mb(maxUpload())} MB`);
        body.fileName = f.name; body.fileBase64 = await readFileBase64(f);
        if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') {
          try { body.resumeText = await pdfText(f); } catch { throw new Error('Could not read text from this PDF. Please paste the text below.'); }
        }
      }
      const { trackingCode } = await api(`/public/jobs/${job.id}/apply`, 'POST', body);
      fill(view, h('div', { class: 'card' }, h('h1', {}, 'Application received'), h('p', {}, `Thank you, ${name.value}. Your application for ${job.title} is in.`),
        h('p', {}, 'Keep this tracking code. You need it and your email to check your status:'), h('div', { class: 'code' }, trackingCode),
        h('p', {}, h('a', { href: '#/status' }, 'Check status'), ' · ', h('a', { href: '#/' }, 'Back to jobs'))));
    } catch (err) { toast(err.message); busy(btn, false, 'Submit application'); }
  } },
    h('div', { class: 'grid2' }, field('Full name', name), field('Email', email)),
    field(`Resume file (PDF, DOCX or TXT, up to ${mb(maxUpload())} MB)`, file, job.resumeLanguage && `Please send your resume in ${LANG[job.resumeLanguage]}.`), text, h('div', { class: 'row' }, btn));
  fill(view, h('a', { href: '#/' }, '← All jobs'), h('h1', {}, job.title), h('div', { class: 'muted' }, job.company),
    h('div', { class: 'card desc' }, job.description), h('h2', {}, 'Apply'), form,
    h('p', { class: 'muted small' }, 'Your resume is read by an AI to help the hiring team prioritise applications. A person makes every hiring decision.'));
}

async function pageStatus() {
  const code = h('input', { required: true, maxLength: 20, placeholder: 'e.g. K7M2QX9HTR', autocomplete: 'off' });
  const email = h('input', { type: 'email', required: true, maxLength: 254 });
  const out = h('div');
  const btn = h('button', { class: 'primary' }, 'Check status');
  const form = h('form', { class: 'card', onsubmit: async (e) => {
    e.preventDefault(); busy(btn, true, 'Check status'); fill(out, );
    try {
      const r = await api('/public/status', 'POST', { trackingCode: code.value, email: email.value });
      const order = ['submitted', 'in_review', 'shortlisted', 'interview', 'hired'], idx = order.indexOf(r.status);
      out.append(h('div', { class: 'card' }, h('strong', {}, r.jobTitle), h('div', { class: 'muted small' }, `${r.company} · applied ${fmtDate(r.appliedAt)} · updated ${fmtDate(r.updatedAt)}`),
        r.status === 'rejected'
          ? h('p', {}, h('span', { class: 'pill bad' }, LABEL.rejected), ' Thank you for applying. The team has decided not to continue with your application this time.')
          : h('div', { class: 'steps' }, order.map((s, i) => h('div', { class: 'step' + (i <= idx ? ' done' : '') }, LABEL[s])))));
    } catch (err) { toast(err.message); }
    busy(btn, false, 'Check status');
  } }, h('div', { class: 'grid2' }, field('Tracking code', code), field('Email you applied with', email)), btn);
  fill(view, h('h1', {}, 'Check your application'), form, out);
}

// ---------------- HR pages ----------------
async function pageHrLogin() {
  if (me) { location.hash = '#/hr'; return; }
  let mode = 'login';
  const draw = () => {
    const email = h('input', { type: 'email', required: true, autocomplete: 'username' });
    const pw = h('input', { type: 'password', required: true, minLength: mode === 'register' ? 10 : 1, autocomplete: mode === 'register' ? 'new-password' : 'current-password' });
    const company = h('input', { required: true, maxLength: 200 }), nm = h('input', { required: true, maxLength: 200 });
    const btn = h('button', { class: 'primary' }, mode === 'login' ? 'Log in' : 'Create account');
    const form = h('form', { class: 'card', onsubmit: async (e) => {
      e.preventDefault(); busy(btn, true);
      try {
        me = await api(mode === 'login' ? '/hr/login' : '/hr/register', 'POST', mode === 'login' ? { email: email.value, password: pw.value } : { companyName: company.value, name: nm.value, email: email.value, password: pw.value });
        location.hash = '#/hr'; route();
      } catch (err) { toast(err.message); busy(btn, false); btn.textContent = mode === 'login' ? 'Log in' : 'Create account'; }
    } }, mode === 'register' && [field('Company name', company), field('Your name', nm)], field('Email', email),
      field('Password', pw, mode === 'register' ? 'At least 10 characters' : null), btn);
    fill(view, h('h1', {}, 'HR sign in'), h('div', { class: 'tabs' },
      h('button', { class: mode === 'login' ? 'on' : '', onclick: () => { mode = 'login'; draw(); } }, 'Log in'),
      h('button', { class: mode === 'register' ? 'on' : '', onclick: () => { mode = 'register'; draw(); } }, 'Register company')), form);
  };
  draw();
}

async function pageHr() {
  if (!me) { location.hash = '#/hr/login'; return; }
  const jobs = await api('/hr/jobs');
  const t = h('input', { required: true, maxLength: 200 });
  const d = h('textarea', { rows: 6, required: true, maxLength: 10000, placeholder: 'Responsibilities, must-have skills, nice-to-haves…' });
  const ideal = h('textarea', { rows: 6, maxLength: 10000, placeholder: 'Paste the resume or profile of your ideal candidate…' });
  const yrs = h('input', { type: 'number', min: 0, max: 60, placeholder: 'e.g. 2' });
  const deg = h('select', {}, h('option', { value: '' }, 'No requirement'), ['diploma', 'bachelor', 'master', 'doctorate'].map((k) => h('option', { value: k }, DEGREE[k])));
  const amin = h('input', { type: 'number', min: 14, max: 90 }), amax = h('input', { type: 'number', min: 14, max: 90 });
  const wts = weightInputs(jobWeights()), langs = langFields();
  const btn = h('button', { class: 'primary' }, 'Post job');
  const form = h('form', { class: 'card', hidden: true, onsubmit: async (e) => {
    e.preventDefault(); if (!wts.ok()) { toast('The score weights must add up to 100'); return; } busy(btn, true);
    try {
      const j = await api('/hr/jobs', 'POST', { title: t.value, description: d.value, idealResume: ideal.value, weights: wts.value(), ...langs.value(), filters: { minYearsExperience: yrs.value, minDegree: deg.value, ageMin: amin.value, ageMax: amax.value } });
      location.hash = `#/hr/jobs/${j.id}`;
    } catch (err) { toast(err.message); busy(btn, false); btn.textContent = 'Post job'; }
  } }, h('h2', { style: 'margin-top:0' }, 'New job'), field('Job title', t), field('Description and requirements', d),
    field('Ideal resume (the baseline the AI compares applicants against)', ideal, 'If empty, the job description is used as the baseline.'),
    h('h3', {}, 'Pre-screening filters (optional)'),
    h('div', { class: 'grid2' }, field('Minimum years of experience', yrs), field('Minimum degree', deg)),
    h('div', { class: 'grid2' }, field('Minimum age', amin), field('Maximum age', amax)),
    h('div', { class: 'hint' }, 'Age filters are optional and can be unlawful or unfair in some places. Check your local rules before using them. Filters only use what the resume states; missing values are flagged for review, not rejected.'),
    h('h3', {}, 'Language'), langs.el,
    h('h3', {}, 'Score weights'), h('div', { class: 'hint' }, 'How much each part of the AI match counts towards the 0-100 score. You can change this later on the job page.'), wts.el,
    h('div', { class: 'row', style: 'margin-top:12px' }, btn));
  fill(view, h('div', { class: 'row spread' }, h('div', {}, h('h1', {}, 'Your jobs'), h('div', { class: 'muted' }, me.company)),
    h('button', { class: 'primary', onclick: () => { form.hidden = !form.hidden; } }, '+ New job')), form,
    jobs.length ? jobs.map((j) => h('a', { class: 'card', href: `#/hr/jobs/${j.id}` }, h('div', { class: 'row spread' }, h('strong', {}, j.title),
      h('span', { class: 'row', style: 'gap:6px' }, h('span', { class: 'pill' + (j.status === 'open' ? ' good' : '') }, j.status), h('span', { class: 'pill' }, `${j.applicants} applicant${j.applicants === 1 ? '' : 's'}`),
        j.counts?.toReview ? h('span', { class: 'pill acc' }, `${j.counts.toReview} to review`) : '', j.counts?.secondLook ? h('span', { class: 'pill' }, `${j.counts.secondLook} worth a second look`) : '',
        j.counts?.working ? h('span', { class: 'pill mid' }, `${j.counts.working} AI working`) : '', j.counts?.failed ? h('span', { class: 'pill bad' }, `${j.counts.failed} AI failed`) : '')),
      h('div', { class: 'muted small' }, `Posted ${fmtDate(j.createdAt)}`))) : h('p', { class: 'muted' }, 'No jobs yet. Post your first job to start receiving applications.'));
}

async function pageHrJob(id) {
  if (!me) { location.hash = '#/hr/login'; return; }
  const jobs = await api('/hr/jobs'), job = jobs.find((j) => j.id === id);
  if (!job) { fill(view, h('p', {}, 'Job not found. '), h('a', { href: '#/hr' }, 'Back')); return; }
  const open = new Set(), pick = new Set(); let rows = [];
  const list = h('div');
  const f = job.filters || {};
  const filterText = [f.minYearsExperience != null && `≥ ${f.minYearsExperience} yrs experience`, f.minDegree && `≥ ${DEGREE[f.minDegree]}`, f.ageMin != null && `age ≥ ${f.ageMin}`, f.ageMax != null && `age ≤ ${f.ageMax}`].filter(Boolean).join(' · ') || 'none';
  const toggle = h('button', { class: 'sec', onclick: async () => { const j = await api(`/hr/jobs/${job.id}`, 'PATCH', { status: job.status === 'open' ? 'closed' : 'open' }); job.status = j.status; toggle.textContent = job.status === 'open' ? 'Close job' : 'Reopen job'; pill.textContent = job.status; pill.className = 'pill' + (job.status === 'open' ? ' good' : ''); } }, job.status === 'open' ? 'Close job' : 'Reopen job');
  const pill = h('span', { class: 'pill' + (job.status === 'open' ? ' good' : '') }, job.status);
  const wts = weightInputs(jobWeights(job)), saveW = h('button', { class: 'sec' }, 'Save weights');
  const weightForm = h('form', { onsubmit: async (e) => {
    e.preventDefault(); if (!wts.ok()) { toast('The score weights must add up to 100'); return; }
    try { busy(saveW, true); job.weights = (await api(`/hr/jobs/${job.id}`, 'PATCH', { weights: wts.value() })).weights; toast('Weights saved, scores updated'); await load(); } catch (err) { toast(err.message); } finally { busy(saveW, false); }
  } }, wts.el, h('div', { class: 'row', style: 'margin-top:8px' }, saveW));
  const langs = langFields(job), saveL = h('button', { class: 'sec' }, 'Save language');
  const langForm = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    try { busy(saveL, true); Object.assign(job, await api(`/hr/jobs/${job.id}`, 'PATCH', langs.value())); toast('Language saved'); } catch (err) { toast(err.message); } finally { busy(saveL, false); }
  } }, langs.el, h('div', { class: 'row', style: 'margin-top:8px' }, saveL));

  async function load() {
    rows = await api(`/hr/jobs/${job.id}/applications`); draw();
    clearTimeout(pollTimer);
    if (rows.some((r) => r.processing?.state === 'pending') && location.hash === `#/hr/jobs/${job.id}`) pollTimer = setTimeout(load, 2000);
  }
  function filterPill(r) {
    if (r.processing?.state === 'pending') return h('span', { class: 'pill mid' }, 'AI working…');
    if (r.processing?.state === 'error') return h('span', { class: 'pill bad' }, 'AI failed');
    if (!r.filter) return '';
    if (!r.filter.passed) return h('span', { class: 'pill bad', title: r.filter.reasons.join('; ') }, 'Filtered out');
    return r.filter.review.length ? h('span', { class: 'pill mid', title: r.filter.review.join('; ') }, 'Needs review') : h('span', { class: 'pill good' }, 'Passed');
  }
  const screening = (r) => [filterPill(r), r.processing?.state === 'done' && r.filter && (r.filter.reasons.length || r.filter.review.length)
    ? h('div', { class: 'small muted reason' }, [...r.filter.reasons, ...r.filter.review].join('; ')) : ''];
  function detail(r) {
    const box = h('div', { class: 'detail' }, 'Loading…');
    api(`/hr/applications/${r.id}`).then((d) => {
      const s = r.summary, sc = r.score;
      const note = h('input', { placeholder: 'Add a note for the hiring team', maxLength: 2000 });
      const notes = h('div', {}, d.notes.map((n) => h('div', { class: 'note' }, h('div', { class: 'small muted' }, `${n.by} · ${fmtDate(n.at)}`), n.text)));
      const summaryPart = s ? [h('strong', {}, 'AI summary'), h('p', { style: 'margin:2px 0 8px' }, s.summary),
          h('div', { class: 'small muted' }, [s.yearsExperience != null && `${s.yearsExperience} yrs relevant experience`, s.highestDegree && DEGREE[s.highestDegree], s.age != null && `age ${s.age} (stated in resume)`].filter(Boolean).join(' · ') || 'No structured facts found'),
          s.experienceNote ? h('div', { class: 'small muted' }, `How experience was worked out: ${s.experienceNote}`) : '',
          s.model ? h('div', { class: 'small muted' }, `Read by: ${s.model}`) : '',
          s.skills.length ? h('div', { class: 'row', style: 'gap:6px;margin:6px 0' }, s.skills.map((k) => h('span', { class: 'pill' }, k))) : '',
          h('div', { class: 'facts' }, [['Highlights', s.highlights], ['Work history', s.workHistory], ['Education', s.education], ['Certificates', s.certifications], ['Languages', s.languages], ['Points to check in the interview', s.concerns]]
            .filter(([, xs]) => xs?.length).map(([t, xs]) => h('div', {}, h('strong', { class: 'small' }, t), h('ul', {}, xs.map((x) => h('li', {}, x))))))] : h('p', { class: 'muted' }, r.processing?.state === 'error' ? `AI step failed: ${r.processing.message}` : 'AI summary not ready yet.');
      fill(box,
        sc ? [h('h3', { style: 'margin-top:0' }, `Match with ideal resume: ${sc.score}/100`), h('p', { style: 'margin:2px 0' }, sc.rationale),
          sc.breakdown ? h('table', { class: 'breakdown' }, h('tbody', {}, Object.entries(sc.breakdown).map(([k, v]) => h('tr', {},
            h('td', {}, `${CRITERIA[k] || k}`, h('div', { class: 'small muted' }, `weight ${v.weight}%`)),
            h('td', { style: 'white-space:nowrap' }, h('span', { class: 'score', style: `color:${scoreColor(v.score * 10)}` }, `${v.score}/10`), h('div', { class: 'bar' }, h('i', { style: `width:${v.score * 10}%;background:${scoreColor(v.score * 10)}` }))),
            h('td', { class: 'small' }, v.reason))))) : '',
          sc.strengths.length ? [h('strong', { class: 'small' }, 'Strengths'), h('ul', {}, sc.strengths.map((x) => h('li', {}, x)))] : '',
          sc.gaps.length ? [h('strong', { class: 'small' }, 'Gaps'), h('ul', {}, sc.gaps.map((x) => h('li', {}, x)))] : ''] : '',
        r.filter && (r.filter.reasons.length || r.filter.review.length) ? h('p', { class: 'small' }, [...r.filter.reasons.map((x) => '✗ ' + x), ...r.filter.review.map((x) => '? ' + x)].join('  ·  ')) : '',
        summaryPart,
        h('h3', {}, 'Team notes'), notes,
        h('form', { class: 'row', style: 'margin-top:6px', onsubmit: async (e) => { e.preventDefault(); if (!note.value.trim()) return; try { const x = await api(`/hr/applications/${r.id}/notes`, 'POST', { text: note.value }); r.notes = x.notes.length; note.value = ''; fill(notes, ...x.notes.map((n) => h('div', { class: 'note' }, h('div', { class: 'small muted' }, `${n.by} · ${fmtDate(n.at)}`), n.text))); } catch (err) { toast(err.message); } } },
          h('div', { style: 'flex:1;min-width:200px' }, note), h('button', { class: 'sec' }, 'Add note')),
        h('div', { class: 'row', style: 'margin-top:10px' },
          d.hasFile ? h('a', { class: 'btn', href: `/api/hr/applications/${r.id}/resume`, download: '' }, 'Download resume') : '',
          h('button', { class: 'sec', onclick: async () => { await api(`/hr/applications/${r.id}/reprocess`, 'POST', {}); toast('Re-running the AI step'); load(); } }, 'Re-run AI')),
        h('details', { style: 'margin-top:10px' }, h('summary', {}, 'Resume text'), h('pre', { class: 'desc small', style: 'max-height:260px;overflow:auto' }, d.resumeText)));
    }).catch((e) => { box.textContent = e.message; });
    return box;
  }
  function table(title, items, ranked, hint) {
    if (!items.length) return '';
    return [h('h2', {}, title), hint && h('div', { class: 'hint', style: 'margin:-6px 0 8px' }, hint), h('div', { class: 'card', style: 'padding:4px 12px' }, h('table', { class: 'ctable' },
      h('thead', {}, h('tr', {}, h('th', {}, ranked ? '#' : ''), h('th', {}, 'Candidate'), h('th', {}, 'AI match'), h('th', {}, 'Screening'), h('th', {}, 'Status'))),
      h('tbody', {}, items.flatMap((r) => {
        const sel = h('select', { class: 'status', 'aria-label': `Status of ${r.candidate.name}`, onclick: (e) => e.stopPropagation(), onchange: async (e) => { try { await api(`/hr/applications/${r.id}`, 'PATCH', { status: e.target.value }); r.status = e.target.value; toast(`Status: ${LABEL[r.status]}`); } catch (err) { toast(err.message); } } },
          meta.statuses.map((s) => h('option', { value: s, selected: s === r.status }, LABEL[s])));
        const flip = () => { open.has(r.id) ? open.delete(r.id) : open.add(r.id); draw(); };
        const box = h('input', { type: 'checkbox', checked: pick.has(r.id), title: 'Select to compare', 'aria-label': `Compare ${r.candidate.name}`, onclick: (e) => e.stopPropagation(),
          onchange: (e) => { if (e.target.checked && pick.size >= 4) { e.target.checked = false; toast('You can compare up to 4 candidates'); return; } e.target.checked ? pick.add(r.id) : pick.delete(r.id); draw(); } });
        const tr = h('tr', { class: 'cand', tabIndex: 0, onclick: flip, onkeydown: (e) => { if (e.target === tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); flip(); } } },
          h('td', { class: 'rank' }, box, r.rank ?? '–'),
          h('td', {}, h('strong', {}, r.candidate.name), h('div', { class: 'small muted' }, `${r.candidate.email} · ${fmtDate(r.createdAt)}${r.notes ? ` · ${r.notes} note${r.notes > 1 ? 's' : ''}` : ''}`),
            r.summary && h('div', { class: 'small', style: 'margin-top:2px' }, r.summary.summary.length > 120 ? r.summary.summary.slice(0, 120) + '…' : r.summary.summary)),
          h('td', {}, r.score ? h('div', {}, h('span', { class: 'score', style: `color:${scoreColor(r.score.score)}` }, r.score.score), h('div', { class: 'bar' }, h('i', { style: `width:${r.score.score}%;background:${scoreColor(r.score.score)}` }))) : '–'),
          h('td', {}, screening(r)), h('td', {}, sel));
        return open.has(r.id) ? [tr, h('tr', {}, h('td', { colSpan: 5 }, detail(r)))] : [tr];
      }))))];
  }
  function compare() {
    const cs = rows.filter((r) => pick.has(r.id));
    if (cs.length < 2) return '';
    const bar = (n, max) => [h('span', { class: 'score', style: `color:${scoreColor((n * 100) / max)}` }, max === 10 ? `${n}/10` : n),
      h('div', { class: 'bar' }, h('i', { style: `width:${(n * 100) / max}%;background:${scoreColor((n * 100) / max)}` }))];
    const bullets = (xs) => (xs?.length ? h('ul', {}, xs.map((x) => h('li', {}, x))) : '');
    const line = (label, fn) => h('tr', {}, h('th', { scope: 'row' }, label), cs.map((r) => h('td', {}, fn(r) || '–')));
    const w = jobWeights(job);
    return h('div', { class: 'card compare', id: 'compare', style: 'margin-top:24px' }, h('div', { class: 'row spread' }, h('h2', { style: 'margin:0' }, `Comparing ${cs.length} candidates`),
      h('button', { class: 'sec', onclick: () => { pick.clear(); draw(); } }, 'Clear')),
      h('div', { class: 'scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}), cs.map((r) => h('th', {}, r.candidate.name)))),
        h('tbody', {}, line('AI match', (r) => r.score && bar(r.score.score, 100)),
          Object.entries(CRITERIA).map(([k, label]) => line(`${label} (${w[k]}%)`, (r) => { const v = r.score?.breakdown?.[k]; return v && [bar(v.score, 10), h('div', { class: 'small' }, v.reason)]; })),
          line('Experience', (r) => r.summary?.yearsExperience != null && `${r.summary.yearsExperience} yrs`), line('Degree', (r) => DEGREE[r.summary?.highestDegree]),
          line('Screening', (r) => screening(r)), line('Strengths', (r) => bullets(r.score?.strengths)), line('Gaps', (r) => bullets(r.score?.gaps))))));
  }
  function draw() {
    const ranked = rows.filter((r) => r.rank), other = rows.filter((r) => !r.rank && (!r.filter || r.filter.passed || r.processing?.state !== 'done'));
    const out = rows.filter((r) => !r.rank && r.filter && !r.filter.passed && r.processing?.state === 'done');
    const second = out.filter((r) => r.secondLook).sort((a, b) => b.score.score - a.score.score);
    fill(list, pick.size > 0 && h('button', { class: 'primary comparebar', disabled: pick.size < 2, onclick: () => document.getElementById('compare').scrollIntoView({ behavior: 'smooth' }) },
      pick.size < 2 ? 'Tick one more to compare' : `Compare ${pick.size} candidates`),
      rows.length ? [table('Ranked candidates', ranked, true),
      table('Worth a second look', second, false, 'Removed by one of your filters, but the AI score is 70 or more and 3 of the 4 criteria are 7/10 or higher.'),
      table('Processing or needs attention', other, false), table('Filtered out by your criteria', out.filter((r) => !r.secondLook), false), compare()] : h('p', { class: 'muted' }, 'No applications yet. Candidates apply from the Jobs page.'));
  }
  fill(view, h('a', { href: '#/hr' }, '← All jobs'), h('div', { class: 'row spread' }, h('h1', {}, job.title), h('div', { class: 'row' }, pill, toggle)),
    h('details', { class: 'card' }, h('summary', {}, 'Job details and screening setup'), h('h3', {}, 'Description'), h('div', { class: 'desc' }, job.description),
      h('h3', {}, 'Ideal resume (AI baseline)'), h('div', { class: 'desc' }, job.idealResume || '(not set: the job description is used)'), h('h3', {}, 'Filters'), h('div', {}, filterText),
      h('h3', {}, 'Language'), h('div', { class: 'hint' }, 'A new summary language applies to new applications. Press Re-run AI on a candidate to redo an older one.'), langForm,
      h('h3', {}, 'Score weights'), h('div', { class: 'hint' }, 'Changing these updates every score on this page at once. The AI is not run again.'), weightForm),
    list);
  await load();
}

// ---------------- router ----------------
async function route() {
  clearTimeout(pollTimer); renderNav();
  const path = (location.hash || '#/').slice(1); renderFooter(path);
  try {
    let m;
    if (path === '/' || path === '') await pageJobs();
    else if ((m = /^\/jobs\/([\w-]+)$/.exec(path))) await pageApply(m[1]);
    else if (path === '/status') await pageStatus();
    else if (path === '/hr/login') await pageHrLogin();
    else if (path === '/hr') await pageHr();
    else if ((m = /^\/hr\/jobs\/([\w-]+)$/.exec(path))) await pageHrJob(m[1]);
    else fill(view, h('p', {}, 'Page not found. '), h('a', { href: '#/' }, 'Home'));
  } catch (e) {
    if (e.status === 401) { me = null; renderNav(); location.hash = '#/hr/login'; return; }
    fill(view, h('div', { class: 'card' }, e.message));
  }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);
meta = await api('/status');
try { const r = await api('/hr/me'); me = r.loggedIn === false ? null : r; } catch { me = null; }
route();
