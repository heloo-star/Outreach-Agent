"use strict";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let S = null;                 // latest server state
const approved = new Set();   // draft ids approved in this session
const renderedDraftIds = {};  // per section; avoids re-rendering drafts while the user is editing
let profileDirty = false;
let pitchDirty = false;
let goalsDirty = false;

// The two outreach sections share every screen's code; this table holds what differs.
const TRACKS = {
  research: {
    review: "review", sent: "sent", groups: "universities",
    pending: () => S.pending, sentList: () => S.sent, groupRows: () => S.universities,
    person: ["professor", "professors"], org: ["university", "universities"], orgLabel: "University", orgField: "university",
    count: () => S.config.daily_count, runLabel: "Find professors now",
    ready: () => S.checks.profile.ok, notReady: "Once your Gmail and profile are filled in, the agent finds professors and writes a letter to each one here.",
    notReadyLink: ['#setup', "Go to setup"],
    pageLink: "Faculty page", workLink: "Their paper", aboutLabel: "Their research", workField: "research_summary", workUrl: "paper_url",
  },
  networking: {
    review: "net-review", sent: "net-sent", groups: "companies",
    pending: () => S.net_pending, sentList: () => S.net_sent, groupRows: () => S.companies,
    person: ["person", "people"], org: ["company", "companies"], orgLabel: "Company", orgField: "company",
    count: () => S.config.net_daily_count, runLabel: "Find people now",
    ready: () => S.checks.profile.ok && S.networking_active, notReady: "Fill in your profile and networking goals, and the agent finds people at companies to reach out to and writes a short letter to each.",
    notReadyLink: ['#goals', "Set your goals"],
    pageLink: "Their page", workLink: "What the letter mentions", aboutLabel: "What they've been doing", workField: "recent_work", workUrl: "work_url",
  },
};
const trackOf = (el) => TRACKS[el.closest("[data-track]")?.dataset.track || "research"];
const keyOf = (T) => T === TRACKS.networking ? "networking" : "research";
const pendingAll = () => [...S.pending, ...S.net_pending];
const sentAll = () => [...S.sent, ...S.net_sent];

// ---------- api ----------
async function api(path, body = {}) {
  const res = await fetch("/api/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Token": window.TOKEN },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function toast(msg, bad = false) {
  const t = document.createElement("div");
  t.className = "toast" + (bad ? " bad" : "");
  t.textContent = msg;
  $("#toasts").append(t);
  setTimeout(() => t.remove(), bad ? 6000 : 3200);
}

async function withLoading(btn, fn) {
  btn?.classList.add("loading");
  try { return await fn(); }
  catch (e) { toast(e.message, true); }
  finally { btn?.classList.remove("loading"); }
}

function confirmDialog(title, text, okLabel = "Confirm") {
  const d = $("#confirm-dialog");
  $("#confirm-title").textContent = title;
  $("#confirm-text").textContent = text;
  $("#confirm-ok").textContent = okLabel;
  d.showModal();
  return new Promise((r) => d.addEventListener("close", () => r(d.returnValue === "ok"), { once: true }));
}

// ---------- routing ----------
function route() {
  const view = (location.hash.slice(1) || (S && setupDone() ? "review" : "setup"));
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === "view-" + view));
  $$("nav a").forEach((a) => a.classList.toggle("active", a.dataset.view === view));
  if (view === "activity") loadLogs();
  $$(`#view-${view} .letter textarea.body`).forEach(autosize);
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", route);

// ---------- rendering ----------
const REQUIRED = ["gmail_address", "app_password", "profile", "claude_cli"];
const setupDone = () => REQUIRED.every((k) => S.checks[k].ok);
const fmtHour = (h) => `${h % 12 || 12}:00 ${h < 12 ? "AM" : "PM"}`;

function render(state) {
  S = state;
  renderSidebar();
  renderSetup();
  if (!profileDirty) renderProfile();
  if (!pitchDirty) renderPitch();
  if (!goalsDirty) renderGoals();
  renderTargets();
  for (const T of Object.values(TRACKS)) { renderDrafts(T); renderSent(T); renderGroups(T); }
  renderCoffee();
  renderPhone();
}

const STATUS = { sent: "Emailed", pending: "Waiting for review", rejected: "Rejected" };
const fmtDay = (iso) => {
  if (!iso) return "";
  const d = new Date(iso.length === 10 ? iso + "T12:00:00" : iso);
  return isNaN(d) ? "" : d.toLocaleDateString([], { month: "short", day: "numeric", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
};
const plural = (n, word, many = word + "s") => `${n} ${n === 1 ? word : many}`;

function renderGroups(T) {
  const rows = T.groupRows();
  const view = $(`#view-${T.groups}`);
  $(`#nav-${T.groups}`).textContent = rows.filter((u) => u.sent).length || "";
  const box = $(".groups-list", view);
  const open = new Set($$("details.uni-item[open]", box).map((d) => d.dataset.key));
  if (!rows.length) {
    $(".groups-lede", view).textContent = `Where the ${T.person[1]} you've reached out to work.`;
    box.innerHTML = `<div class="empty"><h2>No ${T.org[1]} yet</h2><p>Once the agent finds ${T.person[1]}, their ${T.org[1]} are tracked here, with how many people you've emailed at each.</p><a class="btn" href="#${T.review}">Go to Review</a></div>`;
    return;
  }
  const people = rows.reduce((n, u) => n + u.professors.length, 0);
  $(".groups-lede", view).textContent = `${plural(people, ...T.person)} at ${plural(rows.length, ...T.org)}. Click one to see who you've contacted there.`;
  box.innerHTML = `<div class="ledger">
    <div class="ledger-head uni-cols"><span>${T.orgLabel}</span><span>Emailed</span><span>Waiting</span><span>Last emailed</span></div>
    ${rows.map((u) => `
    <details class="uni-item" data-key="${esc(u.key)}"${open.has(u.key) ? " open" : ""}>
      <summary class="uni-cols">
        <div class="who">${esc(u.name)}</div>
        <div class="num${u.sent ? "" : " zero"}">${u.sent}</div>
        <div class="num${u.pending ? "" : " zero"}">${u.pending}</div>
        <div class="when">${u.last_sent ? fmtDay(u.last_sent) : "Not yet"}</div>
      </summary>
      <ul class="uni-people">
        ${u.professors.map((p) => `<li class="st-${esc(p.status)}${p.replied ? " st-replied" : ""}">
          <div><div class="pname">${esc(p.name)}</div><div class="pmeta">${esc([p.title, p.department].filter(Boolean).join(", "))}</div></div>
          <div class="pstatus">${p.replied ? "Replied" : (STATUS[p.status] || esc(p.status)) + (p.status === "sent" && p.date ? `, ${fmtDay(p.date)}` : "")}</div>
        </li>`).join("")}
      </ul>
    </details>`).join("")}
  </div>`;
}

function renderPhone() {
  const p = S.phone;
  $("#phone-section").hidden = window.IS_PHONE;
  $("#btn-logout").hidden = !window.IS_PHONE;
  $("#phone-toggle").checked = p.enabled && p.running;
  $("#phone-toggle").disabled = !p.has_password;
  $("#form-phone-password [name=password]").placeholder = p.has_password
    ? "Password saved. Type a new one to change it" : "Choose a password (8+ characters)";
  const st = $("#phone-status");
  st.className = "check-line " + (p.error ? "bad" : p.running ? "ok" : "pending");
  st.textContent = p.error ? p.error
    : p.running ? "On. Open one of these addresses in Safari on your phone."
    : p.has_password ? "Off. Turn it on to reach the app from your phone." : "Set a password first.";
  $("#phone-urls").innerHTML = p.running
    ? (p.urls.length ? p.urls.map((u) => `<div><dt>${esc(u.kind === "Tailscale" ? "Anywhere (Tailscale)" : "Same Wi‑Fi only")}</dt><dd>${esc(u.url)}</dd></div>`).join("")
      : "<div><dt>No network found</dt><dd>Connect this Mac to Wi‑Fi or Tailscale.</dd></div>")
    + (p.urls.some((u) => u.kind === "Tailscale") ? "" : '<div><dt>Anywhere</dt><dd class="muted">Install Tailscale to reach the app away from home.</dd></div>')
    : "";
}

function renderSidebar() {
  const done = REQUIRED.filter((k) => S.checks[k].ok).length;
  const navSetup = $("#nav-setup");
  navSetup.textContent = done === REQUIRED.length ? "" : `${done}/${REQUIRED.length}`;
  navSetup.className = "count" + (done === REQUIRED.length ? "" : " warn");
  $("#nav-review").textContent = S.pending.length || "";
  $("#nav-net-review").textContent = S.net_pending.length || "";
  $("#nav-pitch").textContent = S.pitch_active ? "On" : "";
  $("#nav-goals").textContent = S.networking_active ? "" : "Set up";
  $("#nav-goals").className = "count" + (S.networking_active ? "" : " warn");
  $("#nav-live").hidden = !S.research_running;
  $("#brand-sub").textContent = S.config.email || "Professor outreach";

  const sched = S.checks.schedule.ok;
  $("#sidebar-status").innerHTML = `
    <div class="line">${S.research_running ? '<span class="spinner"></span> Researching now'
      : `<span class="status-dot${sched ? " on" : ""}"></span>${sched ? `Next research at ${fmtHour(S.config.research_hour)}` : "Daily schedule is off"}`}</div>
    <div class="line">${sentAll().length} sent, ${pendingAll().length} to review</div>`;
}

function renderSetup() {
  const c = S.checks;
  for (const el of $$("[data-check]")) {
    const chk = c[el.dataset.check];
    el.className = "step-status" + (chk.ok ? " ok" : chk.optional ? " optional" : "");
    const step = el.closest(".step");
    step.classList.toggle("done", chk.ok);
    step.classList.toggle("todo", !chk.ok && !chk.optional);
    $(".step-state", step).textContent = chk.ok ? "Done" : chk.optional ? "Optional" : "To do";
  }
  for (const el of $$("[data-detail]")) el.textContent = c[el.dataset.detail].detail;

  const done = REQUIRED.filter((k) => c[k].ok).length;
  $("#setup-progress-label").textContent = done === REQUIRED.length ? "You're all set" : `${done} of ${REQUIRED.length} required steps done`;
  $("#setup-progress-hint").textContent = done === REQUIRED.length
    ? `Next research run at ${fmtHour(S.config.research_hour)}`
    : "When you're done, run the full check to test Gmail and Claude sign-in.";
  $("#setup-bar").innerHTML = REQUIRED.map((k) => `<span class="${c[k].ok ? "on" : ""}"></span>`).join("");

  const emailInput = $("#form-email [name=email]");
  if (document.activeElement !== emailInput) emailInput.value = S.config.email;
  $("#form-password [name=password]").placeholder = c.app_password.ok ? "•••• •••• •••• •••• (saved — enter to replace)" : "xxxx xxxx xxxx xxxx";

  fillSelect($("[name=daily_count]"), [1, 2, 3, 5, 8, 10, 15, 20].map((n) => [n, `${n} professor${n > 1 ? "s" : ""}`]), S.config.daily_count);
  fillSelect($("[name=net_daily_count]"), [1, 2, 3, 5, 8, 10].map((n) => [n, `${n} ${n > 1 ? "people" : "person"}`]), S.config.net_daily_count);
  const hours = [...Array(24).keys()].map((h) => [h, fmtHour(h)]);
  fillSelect($("[name=research_hour]"), hours, S.config.research_hour);
  fillSelect($("[name=review_hour]"), hours, S.config.review_hour);
  $("#schedule-toggle").checked = c.schedule.ok;

  $(".resume-view").hidden = $(".resume-remove").hidden = !S.resume;

  $$("[data-run]").forEach((b) => { b.disabled = S.research_running; });
  for (const [k, T] of Object.entries(TRACKS)) {
    $(`#view-${T.review} .research-banner`).hidden = !(S.running_kind === k || S.running_kind === "daily");
  }
}

function fillSelect(sel, opts, value) {
  if (!sel.options.length) sel.innerHTML = opts.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join("");
  if (!opts.some(([v]) => v === value)) sel.insertAdjacentHTML("beforeend", `<option value="${value}">${value}</option>`);
  sel.value = value;
}

const WIDE = new Set(["interests", "projects", "style", "skills", "never_contact"]);
const HINTS = {
  interests: "Be specific. \"Machine learning for medical imaging\" finds better matches than \"AI\".",
  projects: "One to three concrete things you've built or done. Links help.",
  location: "Shown in your emails. Professors are picked from universities everywhere, not just nearby.",
  style: "Anything else the emails should mention or avoid.",
  question: "One or two sentences. Specific beats ambitious.",
  progress: "Only what you've actually done. The emails never invent progress.",
  ask: "The one thing you want from them.",
  keywords: "Used to find professors whose work matches your project.",
};

const PROFILE_GROUPS = [
  ["About you", "Who's writing. Professors see this in every email.", ["name", "grade", "school", "location", "availability", "remote"]],
  ["Your work", "What makes you a good fit. The more specific, the better the matches.", ["interests", "skills", "projects"]],
  ["Where to look", "Optional limits on which professors the agent picks.", ["universities", "avoid", "never_contact"]],
  ["Email instructions", "Anything the agent should always do or avoid when writing.", ["style"]],
];
const PITCH_GROUPS = [
  ["The project", "What you want to work on and why.", ["title", "question", "motivation"]],
  ["Where you are", "Your progress so far, and what you want from the professor.", ["progress", "ask"]],
  ["Matching", "Helps the agent find professors whose work fits your project.", ["keywords"]],
];

function fieldsHTML(fields, values, wide, prefix) {
  return fields.map((f) => {
    const val = esc(values[f.key] || "");
    const id = `${prefix}-${f.key}`;
    const placeholder = esc(f.placeholder.replace(/^Optional\s*[—-]?\s*/, "").replace(/^e\.g\. /, "e.g. "));
    const input = wide.has(f.key)
      ? `<textarea id="${id}" name="${f.key}" rows="3" placeholder="${placeholder}">${val}</textarea>`
      : `<input type="text" id="${id}" name="${f.key}" value="${val}" placeholder="${placeholder}">`;
    const missing = f.required && !String(values[f.key] || "").trim();
    return `<div class="field${wide.has(f.key) ? " wide" : ""}${missing ? " missing" : ""}">
      <label for="${id}">${esc(f.label)}${f.required ? "" : '<span class="opt">Optional</span>'}</label>
      ${input}
      ${HINTS[f.key] ? `<span class="hint">${esc(HINTS[f.key])}</span>` : ""}
    </div>`;
  }).join("");
}

function groupsHTML(groups, fields, values, wide, prefix) {
  const byKey = Object.fromEntries(fields.map((f) => [f.key, f]));
  const used = new Set(groups.flatMap((g) => g[2]));
  const extra = fields.filter((f) => !used.has(f.key)).map((f) => f.key);
  const all = extra.length ? [...groups.slice(0, -1), [...groups.at(-1).slice(0, 2), [...groups.at(-1)[2], ...extra]]] : groups;
  return all.map(([title, desc, keys]) => {
    const fs = keys.map((k) => byKey[k]).filter(Boolean);
    return fs.length ? `<section class="form-group">
      <div class="form-group-head"><h2>${esc(title)}</h2><p>${esc(desc)}</p></div>
      <div class="fields">${fieldsHTML(fs, values, wide, prefix)}</div>
    </section>` : "";
  }).join("");
}

const PITCH_WIDE = new Set(["question", "motivation", "progress", "ask"]);
function renderPitch() {
  $("#pitch-fields").innerHTML = groupsHTML(PITCH_GROUPS, S.pitch_fields, S.pitch, PITCH_WIDE, "x");
  $("#pitch-enabled").checked = !!S.pitch.enabled;
  const missing = S.pitch_fields.filter((f) => f.required && !(S.pitch[f.key] || "").trim()).map((f) => f.label);
  $("#pitch-status").textContent = S.pitch_active ? "On. The next research run will pitch this project."
    : S.pitch.enabled ? "Fill in: " + missing.join(", ") : "Off. Emails ask about general research opportunities.";
  $("#pitch-dirty").textContent = "";
}

const GOALS_GROUPS = [
  ["What you're after", "Every letter asks for a coffee chat. Say what you want to learn and talk about.", ["goal", "ask"]],
  ["Who to reach", "The agent uses these to choose people. Leave optional ones blank to let it decide.", ["industries", "roles", "companies", "where"]],
  ["Your angle", "Optional. Something you can share makes a cold email easier to answer.", ["offer", "avoid"]],
];
const GOALS_WIDE = new Set(["goal", "ask", "offer"]);
Object.assign(HINTS, {
  goal: "Specific beats broad. \"How founders found their first customers\" works better than \"learn about business\".",
  industries: "Comma-separated is fine.",
  offer: "Only real things. The emails never invent experience.",
});

function renderGoals() {
  $("#form-goals").innerHTML = groupsHTML(GOALS_GROUPS, S.networking_fields, S.networking, GOALS_WIDE, "g");
  const missing = S.networking_fields.filter((f) => f.required && !(S.networking[f.key] || "").trim()).map((f) => f.label);
  $("#goals-dirty").textContent = missing.length ? "Still needed: " + missing.join(", ") : "";
  $("#btn-goals-run").hidden = $(".run-count").hidden = !S.networking_active;
}

const TARGET_STATUS = {
  waiting: "Waiting to be researched",
  researching: "Researching now…",
  drafted: "Letter ready in Review",
  not_found: "Couldn't write to them",
  already_contacted: "Already contacted",
};

function renderTargets() {
  const list = S.targets;
  const waiting = list.filter((t) => t.status === "waiting").length;
  $("#target-list").innerHTML = list.length ? list.map((t) => `
    <li class="target st-${esc(t.status)}" data-id="${esc(t.id)}">
      <div class="target-who">
        <div class="pname">${esc(t.name)}</div>
        <div class="pmeta">${esc(t.company)}${t.note ? `. ${esc(t.note)}` : ""}</div>
        ${t.reason ? `<div class="target-reason">${esc(t.reason)}</div>` : ""}
      </div>
      <div class="target-side">
        ${t.status === "drafted" ? `<a href="#net-review">${TARGET_STATUS.drafted}</a>` : `<span class="target-status">${TARGET_STATUS[t.status] || esc(t.status)}</span>`}
        <span class="target-actions">
          ${t.status === "not_found" ? '<button type="button" class="link-btn" data-target-retry>Try again</button>' : ""}
          ${t.status === "researching" ? "" : '<button type="button" class="link-btn danger" data-target-remove>Remove</button>'}
        </span>
      </div>
    </li>`).join("") : '<li class="target-empty">Nobody added yet.</li>';
  const btn = $("#btn-run-targets");
  btn.disabled = S.research_running || !waiting;
  btn.textContent = waiting ? `Research ${plural(waiting, "person", "people")}` : "Research these people";
  $("#btn-clear-targets").hidden = !list.some((t) => !["waiting", "researching"].includes(t.status));
}

function renderProfile() {
  $("#form-profile").innerHTML = groupsHTML(PROFILE_GROUPS, S.profile_fields, S.profile, WIDE, "p");
  $("#profile-dirty").textContent = S.checks.profile.ok ? "" : S.checks.profile.detail;
}

function renderDrafts(T) {
  const view = $(`#view-${T.review}`);
  const pending = T.pending();
  $(".review-date", view).textContent = new Date().toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
  $(".review-lede", view).textContent = pending.length
    ? `${plural(pending.length, "letter")} waiting for you. Edit anything, approve the ones you like, then send. Nothing goes out until you click Send.`
    : T === TRACKS.networking ? "Nothing to review right now. Networking only runs when you start it." : "Nothing to review right now.";
  const ids = pending.map((d) => d.id).join(",");
  const live = new Set(pendingAll().map((d) => d.id));
  for (const id of [...approved]) if (!live.has(id)) approved.delete(id);
  const k = keyOf(T);
  if (ids === renderedDraftIds[k]) return updateSendBar(T);
  renderedDraftIds[k] = ids;

  const box = $(".drafts", view);
  const running = S.running_kind === k || S.running_kind === "daily";
  if (!pending.length) {
    box.innerHTML = `<div class="empty">
      <h2>${running ? `Finding ${T.person[1]}` : T.ready() ? "You're caught up" : "A few things to fill in first"}</h2>
      <p>${running ? "Letters will show up here as soon as the run finishes."
        : T.ready() ? `Start a run and the agent will find ${T.count()} ${T.person[1]} and write a letter to each one here.`
        : T.notReady}</p>
      ${running ? "" : T.ready()
        ? `<button class="btn primary" data-run="${k}">${T.runLabel}</button>`
        : `<a class="btn primary" href="${T.notReadyLink[0]}">${T.notReadyLink[1]}</a>`}
    </div>`;
    $$("[data-run]", box).forEach((b) => { b.disabled = S.research_running; });
  } else {
    box.innerHTML = pending.map((d) => draftHTML(d, T)).join("");
    $$(".letter textarea.body", box).forEach(autosize);
  }
  updateSendBar(T);
}

function autosize(t) {
  t.style.height = "auto";
  t.style.height = t.scrollHeight + 2 + "px";
}

function orgNote(d, T) {
  const u = T.groupRows().find((x) => x.key === d.group_key);
  if (!u) return "";
  const others = u.pending - 1;
  const bits = [];
  if (u.sent) bits.push(`You've already emailed ${plural(u.sent, ...T.person)} here`);
  if (others > 0) bits.push(`${plural(others, "other letter")} here ${others === 1 ? "is" : "are"} waiting`);
  return bits.length ? `<li class="${u.sent >= 3 ? "warn" : ""}">${esc(bits.join(". "))}.</li>` : `<li>First ${T.person[0]} you've contacted here</li>`;
}

function draftHTML(d, T) {
  const role = [d.title, d.department, d[T.orgField]].filter(Boolean).map((r) => `<div>${esc(r)}</div>`).join("");
  const link = (url, label) => url ? `<li><a href="${esc(url)}" target="_blank" rel="noopener">${label}</a></li>` : "";
  const on = approved.has(d.id);
  return `<article class="draft${on ? " approved" : ""}" data-id="${esc(d.id)}">
    <div class="dossier">
      <div class="dossier-cols">
        <div>
          <div class="name">${esc(d.name)}</div>
          <div class="role">${role}</div>
          <ul class="facts">
            ${d.verified
              ? "<li>Email address found on their page</li>"
              : `<li class="warn" title="Open the email source link and confirm the address before sending.">Email address not found on the cited page. Check it before sending.</li>`}
            ${d.email_type === "shared" ? '<li class="warn">This is a shared company inbox, not their own address. Someone else may read it first.</li>' : ""}
            ${orgNote(d, T)}
            ${d.pitched ? "<li>Pitches your project</li>" : ""}
            ${d.humanized ? "<li>Edited for natural writing</li>" : ""}
          </ul>
        </div>
        <div>
          ${d[T.workField] ? `<h4>${T.aboutLabel}</h4><p>${esc(d[T.workField])}</p>` : ""}
          ${d.why_match ? `<h4>Why reach out</h4><p>${esc(d.why_match)}</p>` : ""}
          <ul class="dossier-links">
            ${link(d.profile_url, T.pageLink)}${link(d[T.workUrl], T.workLink)}${link(d.email_source_url, "Where the email was found")}
          </ul>
        </div>
      </div>
    </div>
    <div class="letter">
      <span class="approved-mark">Approved</span>
      <div class="envelope">
        <div class="row"><span class="key">To</span><span class="to">${esc(d.name)} &lt;${esc(d.email)}&gt;</span></div>
        <div class="row"><label class="key" for="s-${esc(d.id)}">Subject</label><input type="text" id="s-${esc(d.id)}" class="subject" value="${esc(d.subject)}"></div>
      </div>
      <textarea class="body" aria-label="Email to ${esc(d.name)}" spellcheck="true">${esc(d.body)}</textarea>
      ${d.original_body ? `<details class="original"><summary>Compare with the first draft</summary><pre>${esc(d.original_body)}</pre></details>` : ""}
      <div class="letter-foot">
        <span class="saved">Click anywhere in the letter to edit it</span>
        <button class="btn ghost danger reject">Reject</button>
        <button class="btn approve-btn${on ? " on" : ""}">${on ? "Approved" : "Approve"}</button>
      </div>
    </div>
  </article>`;
}

function updateSendBar(T) {
  const view = $(`#view-${T.review}`);
  const pending = T.pending();
  const n = pending.filter((d) => approved.has(d.id)).length;
  $(".send-bar", view).hidden = !pending.length;
  $(".approved-count", view).textContent = `${n} of ${pending.length} approved`;
  $(".btn-send", view).disabled = !n;
  $(".btn-send", view).textContent = n ? `Send ${plural(n, "email")}` : "Send approved";
  $(".approve-all", view).checked = n && n === pending.length;
}

function setApproved(card, on) {
  const id = card.dataset.id;
  on ? approved.add(id) : approved.delete(id);
  card.classList.toggle("approved", on);
  const b = $(".approve-btn", card);
  b.classList.toggle("on", on);
  b.textContent = on ? "Approved" : "Approve";
}

const ago = (iso) => {
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} hr ago` : fmtDay(iso);
};
const gmailSearch = (q) => `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(S.config.email)}#search/${encodeURIComponent(q)}`;

function replyCell(d) {
  if (d.reply) return `<span class="reply-tag yes">Replied ${esc(fmtDay(d.reply.at))}</span>`;
  if (d.auto_reply) return '<span class="reply-tag auto">Auto-reply</span>';
  return '<span class="reply-tag none">No reply yet</span>';
}

function renderSent(T) {
  const view = $(`#view-${T.sent}`);
  const sent = T.sentList();
  const box = $(".sent-list", view);
  const replied = sent.filter((d) => d.reply).length;
  const nav = $(`#nav-${T.sent}`);
  nav.textContent = replied ? `${replied} replied` : sent.length || "";
  nav.className = "count" + (replied ? " strong" : "");
  const r = S.replies;
  $(".replies-status", view).className = "replies-status" + (r.error ? " bad" : "");
  $(".replies-status", view).textContent = r.running ? "Checking Gmail for replies…"
    : r.error ? r.error
    : r.checked_at && sent.length ? `Checked Gmail for replies ${ago(r.checked_at)}.` : "";
  $(".btn-check-replies", view).hidden = !sent.length;
  if (!sent.length) {
    $(".sent-lede", view).textContent = T === TRACKS.research ? "Everyone you've emailed. The agent never contacts the same professor twice." : "Everyone you've reached out to for networking. Nobody is emailed twice.";
    box.innerHTML = `<div class="empty"><h2>Nothing sent yet</h2><p>Letters you approve and send from Review are listed here. When someone replies, you'll see it here too.</p><a class="btn" href="#${T.review}">Go to Review</a></div>`;
    return;
  }
  $(".sent-lede", view).textContent = `${plural(sent.length, ...T.person)} emailed, ${replied} replied. Click a row to read the emails.`;
  const open = new Set($$("details.sent-item[open]", box).map((x) => x.dataset.id));
  const rows = [...sent].sort((a, b) => (b.reply?.at || "").localeCompare(a.reply?.at || "") || (b.sent_at || "").localeCompare(a.sent_at || ""));
  box.innerHTML = `<div class="ledger">
    <div class="ledger-head sent-cols"><span>${T === TRACKS.research ? "Professor" : "Person"}</span><span>Subject</span><span>Reply</span><span>Sent</span></div>
    ${rows.map((d) => `
    <details class="sent-item${d.reply ? " has-reply" : ""}" data-id="${esc(d.id)}"${open.has(d.id) ? " open" : ""}>
      <summary class="sent-cols">
        <div><div class="who">${esc(d.name)}</div><div class="uni">${esc(d[T.orgField])}</div></div>
        <div><div class="subj">${esc(d.subject)}</div><div class="addr">${esc(d.email)}</div></div>
        <div>${replyCell(d)}</div>
        <div class="when">${fmtDay(d.sent_at)}</div>
      </summary>
      <div class="thread">
        ${d.reply || d.auto_reply ? (() => { const x = d.reply || d.auto_reply; return `
        <div class="msg reply">
          <div class="msg-head"><strong>${d.reply ? `${esc(d.name)} replied` : "Automatic reply"}</strong><span>${new Date(x.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span></div>
          <div class="msg-body">${esc(x.snippet) || '<span class="muted">No text preview.</span>'}</div>
          <a class="btn" href="${gmailSearch(`from:${d.email}`)}" target="_blank" rel="noopener">Open in Gmail</a>
        </div>`; })() : ""}
        <div class="msg">
          <div class="msg-head"><strong>You wrote</strong><span>${new Date(d.sent_at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span></div>
          <div class="msg-body letter-text">${esc(d.body)}</div>
        </div>
      </div>
    </details>`).join("")}
  </div>`;
}

const COFFEE = { yes: "Yes", no: "No", unclear: "Not sure", waiting: "No reply yet" };
const coffeeAnswer = (d) => d.coffee?.answer || (d.reply ? "unclear" : "waiting");
const fmtWhen = (t) => new Date(t).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function renderCoffee() {
  const view = $("#view-coffee");
  const box = $(".coffee-list", view);
  const rows = S.net_sent;
  const yes = rows.filter((d) => coffeeAnswer(d) === "yes");
  const no = rows.filter((d) => coffeeAnswer(d) === "no").length;
  const upcoming = yes.filter((d) => d.coffee.time && new Date(d.coffee.time) > new Date()).length;
  $("#nav-coffee").textContent = upcoming ? `${upcoming} upcoming` : yes.length || "";
  $("#nav-coffee").className = "count" + (upcoming ? " strong" : "");
  const r = S.replies;
  $(".replies-status", view).className = "replies-status" + (r.error ? " bad" : "");
  $(".replies-status", view).textContent = r.running ? "Checking Gmail for replies…" : r.error || "";
  $(".btn-check-replies", view).hidden = !rows.length;
  if (view.contains(document.activeElement) && document.activeElement.matches("select, input")) return;  // don't wipe an edit in progress
  if (!rows.length) {
    $(".coffee-lede", view).textContent = "Who said yes or no to a coffee chat, and when you're meeting.";
    box.innerHTML = `<div class="empty"><h2>No coffee chats yet</h2><p>Every networking letter asks for a coffee chat. When people reply, the agent records whether they said yes or no, and the time if they suggested one. You can change anything here.</p><a class="btn" href="#net-review">Go to Review</a></div>`;
    return;
  }
  $(".coffee-lede", view).textContent = `${yes.length} said yes, ${no} said no, ${rows.filter((d) => coffeeAnswer(d) === "waiting").length} haven't replied. The agent fills this in from replies; change anything that's wrong.`;
  const order = { yes: 0, unclear: 1, waiting: 2, no: 3 };
  const sorted = [...rows].sort((a, b) => order[coffeeAnswer(a)] - order[coffeeAnswer(b)]
    || (a.coffee?.time || "9999").localeCompare(b.coffee?.time || "9999") || (b.sent_at || "").localeCompare(a.sent_at || ""));
  box.innerHTML = `<div class="ledger">
    <div class="ledger-head coffee-cols"><span>Person</span><span>Coffee chat?</span><span>When</span><span>What they said</span></div>
    ${sorted.map((d) => {
      const a = coffeeAnswer(d), c = d.coffee || {};
      const said = [c.time_text && `Suggested: ${esc(c.time_text)}`, esc(c.summary)].filter(Boolean).join("<br>")
        || (d.reply ? esc(d.reply.snippet.slice(0, 140)) : '<span class="auto">Emailed ' + esc(fmtDay(d.sent_at)) + "</span>");
      return `<div class="coffee-row coffee-cols ans-${a}" data-id="${esc(d.id)}">
        <div><div class="who">${esc(d.name)}</div><div class="uni">${esc(d.company)}</div></div>
        <div><select class="coffee-answer" aria-label="Did ${esc(d.name)} say yes?">
          ${Object.entries(COFFEE).map(([k, l]) => `<option value="${k}"${k === a ? " selected" : ""}>${l}</option>`).join("")}
        </select></div>
        <div class="coffee-time"><input type="datetime-local" class="coffee-when" value="${esc(c.time || "")}" ${a === "yes" ? "" : "disabled"} aria-label="Coffee chat time"
          title="${c.time ? esc(fmtWhen(c.time)) : "Set the time you agreed on"}"></div>
        <div class="said">${said}${c.answer && !c.manual ? '<br><span class="auto">Read from their reply</span>' : ""}</div>
      </div>`;
    }).join("")}
  </div>`;
}

document.addEventListener("change", async (e) => {
  const row = e.target.closest(".coffee-row");
  if (!row) return;
  const answer = $(".coffee-answer", row).value, time = $(".coffee-when", row).value;
  try {
    e.target.blur();
    render(await api("coffee", { id: row.dataset.id, answer, time }));
    toast(answer === "yes" && time ? `Saved: ${fmtWhen(time)}` : "Saved");
  } catch (err) { toast(err.message, true); }
});

async function loadLogs() {
  let research, app;
  try { ({ research, app } = await api("logs")); }
  catch (err) { toast("Couldn't load activity: " + err.message, true); return; }
  const fmt = (lines) => lines.length
    ? lines.map((l) => {
        const cls = /error|fail|incomplete|rejected the login/i.test(l) ? "l-bad" : /queued|sent to|verified=True/.test(l) ? "l-ok" : "";
        return `<span class="${cls}">${esc(l)}</span>`;
      }).join("\n")
    : "Nothing yet.";
  for (const [el, lines] of [[$("#log-research"), research], [$("#log-app"), app]]) {
    // Stay pinned to the newest line unless the user has scrolled up to read.
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    el.innerHTML = fmt(lines);
    if (atBottom) el.scrollTop = el.scrollHeight;
  }
  $("#research-state").textContent = S?.research_running ? "Running now…" : "";
}

// ---------- actions ----------
document.addEventListener("click", async (e) => {
  const t = e.target;

  if (t.closest("[data-run]")) {
    const btn = t.closest("[data-run]");
    const k = btn.dataset.run, T = TRACKS[k] || TRACKS.networking;
    await withLoading(btn, async () => {
      if (k === "targets") {
        const n = S.targets.filter((x) => x.status === "waiting").length;
        render(await api("research", { kind: "targets" }));
        return toast(`Researching ${plural(n, "person", "people")}. This takes a few minutes. Letters appear in Review.`);
      }
      render(await api("research", { kind: k }));
      toast(`Finding ${T.count()} ${T.person[1]}. This takes a few minutes.`);
      location.hash = "#" + T.review;
      renderedDraftIds[k] = "-";
      renderDrafts(T);
    });
    return;
  }

  const target = t.closest(".target");
  if (target && (t.closest("[data-target-remove]") || t.closest("[data-target-retry]"))) {
    const remove = !!t.closest("[data-target-remove]");
    await withLoading(t, async () => render(await api("targets", remove ? { remove: target.dataset.id } : { retry: target.dataset.id })));
    return;
  }

  const card = t.closest(".draft");
  if (card && t.closest(".approve-btn")) return setApproved(card, !approved.has(card.dataset.id)), updateSendBar(trackOf(card));
  if (card && t.closest(".reject")) {
    if (!(await confirmDialog("Reject this draft?", `${$(".name", card).textContent} won't be emailed and won't be suggested again.`, "Reject"))) return;
    await withLoading(t, async () => {
      approved.delete(card.dataset.id);
      card.remove();
      const T = trackOf(card);
      renderedDraftIds[keyOf(T)] = T.pending().filter((d) => d.id !== card.dataset.id).map((d) => d.id).join(",");
      render(await api("reject", { id: card.dataset.id }));
    });
  }
});

$$(".approve-all").forEach((box) => box.addEventListener("change", (e) => {
  const view = e.target.closest(".view");
  $$(".draft", view).forEach((c) => setApproved(c, e.target.checked));
  updateSendBar(trackOf(view));
}));

$$(".btn-send").forEach((btn) => btn.addEventListener("click", async (e) => {
  const view = e.currentTarget.closest(".view"), T = trackOf(view), k = keyOf(T);
  const cards = $$(".draft", view).filter((c) => approved.has(c.dataset.id));
  if (!cards.length) return;
  const names = cards.map((c) => $(".name", c).textContent);
  const resume = S.resume && T === TRACKS.research;
  const ok = await confirmDialog(`Send ${plural(cards.length, "email")}?`,
    `To ${names.join(", ")}. From ${S.config.email}${resume ? ", with your resume attached" : ""}. This can't be undone.`, "Send now");
  if (!ok) return;
  await withLoading(e.currentTarget, async () => {
    const payload = cards.map((c) => ({ id: c.dataset.id, subject: $(".subject", c).value, body: $(".body", c).value }));
    const { results, state } = await api("send", { approved: payload });
    const bad = results.filter((r) => !r.ok);
    renderedDraftIds[k] = "-";
    render(state);
    if (results.length - bad.length) toast(`Sent ${plural(results.length - bad.length, "email")}`);
    bad.forEach((r) => toast(`Couldn't send to ${r.name}: ${r.error}`, true));
  });
}));

// Autosave draft edits so nothing is lost on refresh.
let saveTimers = {};
document.addEventListener("input", (e) => {
  const card = e.target.closest(".draft");
  if (card) {
    if (e.target.matches("textarea.body")) autosize(e.target);
    const id = card.dataset.id;
    $(".saved", card).textContent = "Saving…";
    clearTimeout(saveTimers[id]);
    saveTimers[id] = setTimeout(async () => {
      await api("draft/save", { id, subject: $(".subject", card).value, body: $(".body", card).value }).catch((err) => toast(err.message, true));
      $(".saved", card).textContent = "Changes saved. This is the version that will be sent.";
    }, 700);
  }
  if (e.target.closest("#form-pitch") && e.target.name !== "enabled") {
    pitchDirty = true;
    $("#pitch-dirty").textContent = "Unsaved changes";
  }
  if (e.target.closest("#form-goals")) {
    goalsDirty = true;
    $("#goals-dirty").textContent = "Unsaved changes";
  }
  if (e.target.closest("#form-profile")) {
    profileDirty = true;
    $("#profile-dirty").textContent = "Unsaved changes";
  }
});

$("#form-email").addEventListener("submit", async (e) => {
  e.preventDefault();
  await withLoading($("button", e.target), async () => {
    render(await api("config", { email: e.target.email.value }));
    toast("Gmail address saved");
  });
});

$("#form-password").addEventListener("submit", async (e) => {
  e.preventDefault();
  await withLoading($("button", e.target), async () => {
    render(await api("password", { password: e.target.password.value }));
    e.target.reset();
    toast("App password saved to Keychain. Testing sign-in…");
    runDeepCheck();
  });
});

$("#form-profile").addEventListener("submit", async (e) => {
  e.preventDefault();
  await withLoading($("#view-profile .sticky-bar .btn"), async () => {
    const data = Object.fromEntries(new FormData(e.target));
    profileDirty = false;
    render(await api("profile", data));
    toast(S.checks.profile.ok ? "Profile saved" : "Saved. " + S.checks.profile.detail);
  });
});

$("#form-target").addEventListener("submit", async (e) => {
  e.preventDefault();
  await withLoading($("button", e.target), async () => {
    const add = Object.fromEntries(new FormData(e.target));
    render(await api("targets", { add }));
    e.target.reset();
    $("[name=name]", e.target).focus();
    toast(`Added ${add.name}`);
  });
});

$("#btn-clear-targets").addEventListener("click", async (e) => {
  await withLoading(e.currentTarget, async () => render(await api("targets", { clear_done: true })));
});

$("#form-goals").addEventListener("submit", async (e) => {
  e.preventDefault();
  await withLoading($("#view-goals .sticky-bar .btn.primary"), async () => {
    goalsDirty = false;
    render(await api("networking", Object.fromEntries(new FormData(e.target))));
    toast(S.networking_active ? "Goals saved. You can find people now." : "Saved. Fill in the required fields to start networking.");
  });
});

async function savePitch(btn) {
  await withLoading(btn, async () => {
    const f = $("#form-pitch");
    const data = Object.fromEntries(new FormData(f));
    data.enabled = $("#pitch-enabled").checked;
    pitchDirty = false;
    render(await api("pitch", data));
    toast(S.pitch_active ? "Pitch saved. The next research run will use it." : data.enabled ? "Saved. Fill in the required fields to turn it on." : "Pitch saved (off)");
  });
}
$("#form-pitch").addEventListener("submit", (e) => { e.preventDefault(); savePitch($("#view-pitch .sticky-bar .btn")); });
$("#pitch-enabled").addEventListener("change", () => savePitch());

$$("[data-config]").forEach((sel) => sel.addEventListener("change", async () => {
  try {
    render(await api("config", { [sel.name]: Number(sel.value) }));
    toast(sel.name === "net_daily_count" ? "Saved" : "Schedule updated");
  } catch (err) { toast(err.message, true); }
}));

$("#schedule-toggle").addEventListener("change", async (e) => {
  try {
    render(await api("schedule", { enabled: e.target.checked }));
    toast(e.target.checked ? `On. Research runs daily at ${fmtHour(S.config.research_hour)}.` : "Daily schedule turned off");
  } catch (err) { e.target.checked = !e.target.checked; toast(err.message, true); }
});

$(".resume-input").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const data = btoa(new Uint8Array(await file.arrayBuffer()).reduce((s, b) => s + String.fromCharCode(b), ""));
  try { render(await api("resume", { data })); toast("Resume uploaded"); }
  catch (err) { toast(err.message, true); }
  e.target.value = "";
});

$(".resume-remove").addEventListener("click", async (e) => {
  await withLoading(e.target, async () => { render(await api("resume/delete")); toast("Resume removed"); });
});

$("#btn-test-email").addEventListener("click", (e) => withLoading(e.currentTarget, async () => {
  const r = await api("test-email");
  toast(`Test email sent to ${r.to}. Check that inbox.`);
}));

function setDeep(key, chk) {
  const el = $(`[data-deep=${key}]`);
  el.className = "check-line " + (chk ? (chk.ok ? "ok" : "bad") : "pending");
  el.textContent = chk ? (chk.ok ? "✓ " : "✕ ") + chk.detail : "Checking…";
}

async function runDeepCheck(btn) {
  setDeep("gmail_login"); setDeep("claude_auth");
  await withLoading(btn, async () => {
    const r = await api("checks");
    setDeep("gmail_login", r.gmail_login);
    setDeep("claude_auth", r.claude_auth);
    const bad = [r.gmail_login, r.claude_auth].filter((c) => !c.ok);
    toast(bad.length ? "Some checks failed. See details on the page." : "Gmail and Claude are both working", !!bad.length);
  });
}
$("#form-phone-password").addEventListener("submit", async (e) => {
  e.preventDefault();
  await withLoading($("button", e.target), async () => {
    const had = S.phone.has_password;
    render(await api("phone", { password: e.target.password.value }));
    e.target.reset();
    toast(had ? "Password changed. Phones will need to sign in again." : "Password set. Now turn on phone access.");
  });
});

$("#phone-toggle").addEventListener("change", async (e) => {
  try {
    render(await api("phone", { enabled: e.target.checked }));
    toast(S.phone.running ? "Phone access is on" : S.phone.error || "Phone access is off", !!S.phone.error);
  } catch (err) { e.target.checked = !e.target.checked; toast(err.message, true); }
});

$$(".btn-check-replies").forEach((btn) => btn.addEventListener("click", (e) => withLoading(e.currentTarget, async () => {
  const { new: n, state } = await api("replies");
  render(state);
  if (S.replies.error) toast(S.replies.error, true);
  else toast(n ? `${plural(n, "new reply", "new replies")} found` : "No new replies");
})));

$("#btn-logout").addEventListener("click", async () => {
  await api("logout").catch(() => {});
  location.replace("/");
});

$("#btn-deep-check").addEventListener("click", (e) => runDeepCheck(e.currentTarget));
$("#btn-refresh-logs").addEventListener("click", (e) => withLoading(e.currentTarget, loadLogs));

// ---------- boot & polling ----------
let wasRunning = false;
async function refresh() {
  try {
    const st = await api("state");
    if (wasRunning && !st.research_running) {
      const n = st.pending.length + st.net_pending.length;
      toast(`Research finished. ${n} letter${n === 1 ? "" : "s"} ready to review.`);
    }
    // Keep the activity logs live while a run is going (and once more when it ends).
    if ((wasRunning || st.research_running) && $("#view-activity").classList.contains("active")) loadLogs();
    wasRunning = st.research_running;
    render(st);
  } catch (e) { /* server restarting; try again next tick */ }
  setTimeout(refresh, S?.research_running ? 4000 : 20000);
}

(async () => {
  try { render(await api("state")); wasRunning = S.research_running; }
  catch (e) { toast("Couldn't reach the agent: " + e.message, true); }
  route();
  setTimeout(refresh, S?.research_running ? 4000 : 20000);
})();
