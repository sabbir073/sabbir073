// Generates self-hosted, animated stats SVGs for the profile README.
// Runs in GitHub Actions with the built-in GITHUB_TOKEN; no third-party services.
// Usage: GITHUB_TOKEN=... node scripts/generate-stats.mjs <login> <outDir>
//        node scripts/generate-stats.mjs --mock <outDir>   (sample data, for local previews)
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const MOCK = args[0] === "--mock";
const LOGIN = MOCK ? "sample" : args[0];
const OUT = args[1] || "dist";
const TOKEN = process.env.GITHUB_TOKEN;

const C = { bg: "#0a0e14", border: "#1e2a3a", text: "#c9d1d9", dim: "#64748b", cyan: "#00e7ff", purple: "#a855f7", violet: "#a78bfa", pink: "#ff4fd8", green: "#27c93f", orange: "#f0883e" };
const MONO = "'JetBrains Mono','Fira Code',Consolas,'DejaVu Sans Mono',monospace";
const SANS = "'Segoe UI',Ubuntu,'Helvetica Neue',Arial,sans-serif";
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const fmt = (n) => (n >= 10000 ? (n / 1000).toFixed(1).replace(/\.0$/, "") + "k" : n.toLocaleString("en-US"));

async function gql(query, variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${TOKEN}`, "Content-Type": "application/json", "User-Agent": "profile-stats" },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (!res.ok || json.errors) throw new Error(`GraphQL error ${res.status}: ${JSON.stringify(json.errors || json)}`);
  return json.data;
}

async function fetchData(login) {
  const base = await gql(
    `query($login:String!){ user(login:$login){ name createdAt followers{totalCount}
      pullRequests{totalCount} issues{totalCount}
      contributionsCollection{ totalCommitContributions restrictedContributionsCount
        contributionCalendar{ totalContributions weeks{ contributionDays{ date contributionCount } } } } } }`,
    { login }
  );
  const u = base.user;

  // Repositories (owned, non-fork), paginated.
  const repos = [];
  let cursor = null;
  do {
    const d = await gql(
      `query($login:String!,$cursor:String){ user(login:$login){ repositories(first:100, after:$cursor, ownerAffiliations:OWNER, isFork:false){
        totalCount pageInfo{hasNextPage endCursor}
        nodes{ stargazerCount forkCount languages(first:10, orderBy:{field:SIZE, direction:DESC}){ edges{ size node{ name color } } } } } } }`,
      { login, cursor }
    );
    const r = d.user.repositories;
    repos.push(...r.nodes);
    cursor = r.pageInfo.hasNextPage ? r.pageInfo.endCursor : null;
  } while (cursor);

  // All-time contribution days, one year at a time.
  const days = [];
  const start = new Date(u.createdAt);
  const now = new Date();
  for (let y = start.getUTCFullYear(); y <= now.getUTCFullYear(); y++) {
    const from = new Date(Math.max(Date.UTC(y, 0, 1), start.getTime())).toISOString();
    const to = new Date(Math.min(Date.UTC(y, 11, 31, 23, 59, 59), now.getTime())).toISOString();
    const d = await gql(
      `query($login:String!,$from:DateTime!,$to:DateTime!){ user(login:$login){ contributionsCollection(from:$from,to:$to){
        contributionCalendar{ weeks{ contributionDays{ date contributionCount } } } } } }`,
      { login, from, to }
    );
    for (const w of d.user.contributionsCollection.contributionCalendar.weeks) days.push(...w.contributionDays);
  }

  const langs = {};
  for (const r of repos) for (const e of r.languages.edges) {
    langs[e.node.name] ??= { size: 0, color: e.node.color || C.violet };
    langs[e.node.name].size += e.size;
  }
  const cc = u.contributionsCollection;
  const yearDays = cc.contributionCalendar.weeks.flatMap((w) => w.contributionDays);
  return {
    name: u.name || login,
    followers: u.followers.totalCount,
    prs: u.pullRequests.totalCount,
    issues: u.issues.totalCount,
    repos: repos.length,
    stars: repos.reduce((a, r) => a + r.stargazerCount, 0),
    commitsYear: cc.totalCommitContributions + cc.restrictedContributionsCount,
    contribYear: cc.contributionCalendar.totalContributions,
    days,
    yearDays,
    langs,
  };
}

function mockData() {
  const days = [];
  const d0 = new Date(Date.UTC(2016, 9, 11));
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let t = d0.getTime(); t <= Date.now(); t += 864e5) {
    const r = rnd();
    days.push({ date: new Date(t).toISOString().slice(0, 10), contributionCount: r < 0.55 ? 0 : Math.floor(r * 14) });
  }
  return {
    name: "Sample", followers: 120, prs: 85, issues: 40, repos: 110, stars: 64, commitsYear: 690, contribYear: 760, days,
    yearDays: days.slice(-365),
    langs: { TypeScript: { size: 9e6, color: "#3178c6" }, PHP: { size: 6e6, color: "#4F5D95" }, JavaScript: { size: 4e6, color: "#f1e05a" }, Go: { size: 1.5e6, color: "#00ADD8" }, Python: { size: 1.2e6, color: "#3572A5" }, CSS: { size: 1e6, color: "#663399" }, Dart: { size: 6e5, color: "#00B4AB" }, Blade: { size: 4e5, color: "#f7523f" }, Shell: { size: 1e5, color: "#89e051" } },
  };
}

function streaks(days) {
  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
  const total = sorted.reduce((a, d) => a + d.contributionCount, 0);
  let longest = { len: 0, from: null, to: null }, run = { len: 0, from: null };
  for (const d of sorted) {
    if (d.contributionCount > 0) {
      if (!run.len) run.from = d.date;
      run.len++;
      if (run.len > longest.len) longest = { len: run.len, from: run.from, to: d.date };
    } else run = { len: 0, from: null };
  }
  // Current streak: today may still be empty without breaking it.
  let i = sorted.length - 1;
  if (i >= 0 && sorted[i].contributionCount === 0) i--;
  let cur = 0, curFrom = null, curTo = i >= 0 ? sorted[i].date : null;
  while (i >= 0 && sorted[i].contributionCount > 0) { cur++; curFrom = sorted[i].date; i--; }
  return { total, first: sorted[0]?.date, current: { len: cur, from: curFrom, to: cur ? curTo : null }, longest };
}

const range = (a, b) => {
  if (!a || !b) return "–";
  const o = { month: "short", day: "numeric", timeZone: "UTC" };
  const da = new Date(a + "T00:00:00Z"), db = new Date(b + "T00:00:00Z");
  const sa = da.toLocaleDateString("en-US", o), sb = db.toLocaleDateString("en-US", o);
  return da.getUTCFullYear() === db.getUTCFullYear()
    ? `${sa} – ${sb}, ${db.getUTCFullYear()}`
    : `${sa} '${String(da.getUTCFullYear()).slice(2)} – ${sb} '${String(db.getUTCFullYear()).slice(2)}`;
};
const md = (iso) => (iso ? new Date(iso + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "–");

function frame(w, h, title, body, label) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}">
<defs>
<linearGradient id="gl" x1="0" x2="1"><stop offset="0" stop-color="${C.cyan}"/><stop offset=".5" stop-color="${C.violet}"/><stop offset="1" stop-color="${C.pink}"/></linearGradient>
<radialGradient id="glow" cx="1" cy="0" r="1"><stop offset="0" stop-color="${C.purple}" stop-opacity=".18"/><stop offset="1" stop-color="${C.purple}" stop-opacity="0"/></radialGradient>
<style>.t{font:700 17px ${SANS};fill:url(#gl)}.l{font:500 13.5px ${SANS};fill:${C.dim}}.v{font:700 15px ${MONO};fill:${C.text}}.big{font:800 30px ${SANS}}.s{font:500 12px ${SANS};fill:${C.dim}}.f{opacity:0;animation:f .5s ease forwards}@keyframes f{to{opacity:1}}</style>
</defs>
<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="14" fill="${C.bg}" stroke="${C.border}" stroke-width="1.5"/>
<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="14" fill="url(#glow)"/>
<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="14" fill="none" stroke="url(#gl)" stroke-width="1.5" stroke-dasharray="120 ${2 * (w + h)}" pathLength="${2 * (w + h) + 120}"><animate attributeName="stroke-dashoffset" values="${2 * (w + h) + 120};0" dur="8s" repeatCount="indefinite"/></rect>
${title ? `<text x="24" y="38" class="t">${esc(title)}</text>` : ""}
${body}
</svg>`;
}

const ICONS = {
  star: "M8 .25a.75.75 0 0 1 .673.418l1.882 3.815 4.21.612a.75.75 0 0 1 .416 1.279l-3.046 2.97.719 4.192a.751.751 0 0 1-1.088.791L8 12.347l-3.766 1.98a.75.75 0 0 1-1.088-.79l.72-4.194L.818 6.374a.75.75 0 0 1 .416-1.28l4.21-.611L7.327.668A.75.75 0 0 1 8 .25Z",
  commit: "M11.93 8.5a4.002 4.002 0 0 1-7.86 0H.75a.75.75 0 0 1 0-1.5h3.32a4.002 4.002 0 0 1 7.86 0h3.32a.75.75 0 0 1 0 1.5Zm-1.43-.75a2.5 2.5 0 1 0-5 0 2.5 2.5 0 0 0 5 0Z",
  pr: "M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354Z",
  issue: "M8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Z",
  repo: "M2 2.5A2.5 2.5 0 0 1 4.5 0h8.75a.75.75 0 0 1 .75.75v12.5a.75.75 0 0 1-.75.75h-2.5a.75.75 0 0 1 0-1.5h1.75v-2h-8a1 1 0 0 0-.714 1.7.75.75 0 1 1-1.072 1.05A2.495 2.495 0 0 1 2 11.5Zm10.5-1h-8a1 1 0 0 0-1 1v6.708A2.486 2.486 0 0 1 4.5 9h8ZM5 12.25a.25.25 0 0 1 .25-.25h3.5a.25.25 0 0 1 .25.25v3.25a.25.25 0 0 1-.4.2l-1.45-1.087a.249.249 0 0 0-.3 0L5.4 15.7a.25.25 0 0 1-.4-.2Z",
  people: "M2 5.5a3.5 3.5 0 1 1 5.898 2.549 5.508 5.508 0 0 1 3.034 4.084.75.75 0 1 1-1.482.235 4 4 0 0 0-7.9 0 .75.75 0 0 1-1.482-.236A5.507 5.507 0 0 1 3.102 8.05 3.493 3.493 0 0 1 2 5.5ZM11 4a3.001 3.001 0 0 1 2.22 5.018 5.01 5.01 0 0 1 2.56 3.012.749.749 0 0 1-.885.954.752.752 0 0 1-.549-.514 3.507 3.507 0 0 0-2.522-2.372.75.75 0 0 1-.574-.73v-.352a.75.75 0 0 1 .416-.672A1.5 1.5 0 0 0 11 5.5.75.75 0 0 1 11 4Zm-5.5-.5a2 2 0 1 0-.001 3.999A2 2 0 0 0 5.5 3.5Z",
};

function statsCard(d) {
  const rows = [
    ["star", "Total stars earned", d.stars, C.orange],
    ["commit", "Commits (last 12 months)", d.commitsYear, C.green],
    ["pr", "Pull requests", d.prs, C.cyan],
    ["issue", "Issues", d.issues, C.pink],
    ["repo", "Public repositories", d.repos, C.violet],
    ["people", "Followers", d.followers, C.cyan],
  ];
  const body = rows.map(([ic, label, val, col], i) => {
    const y = 72 + i * 27;
    return `<g class="f" style="animation-delay:${0.15 * i + 0.2}s"><g transform="translate(24 ${y - 13}) scale(1)"><path d="${ICONS[ic]}" fill="${col}"/></g>
<text x="50" y="${y}" class="l">${esc(label)}</text><text x="300" y="${y}" class="v" text-anchor="end">${fmt(val)}</text></g>`;
  }).join("\n");
  // Contributions ring on the right.
  const r = 46, cx = 400, cy = 120, circ = 2 * Math.PI * r;
  const ring = `<g class="f" style="animation-delay:.3s">
<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${C.border}" stroke-width="7"/>
<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="url(#gl)" stroke-width="7" stroke-linecap="round" stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${circ.toFixed(1)}" transform="rotate(-90 ${cx} ${cy})"><animate attributeName="stroke-dashoffset" from="${circ.toFixed(1)}" to="0" begin=".4s" dur="1.6s" fill="freeze" calcMode="spline" keyTimes="0;1" keySplines=".2 .8 .2 1"/></circle>
<text x="${cx}" y="${cy + 4}" text-anchor="middle" class="big" fill="url(#gl)" style="font-size:24px">${fmt(d.contribYear)}</text>
<text x="${cx}" y="${cy + 22}" text-anchor="middle" class="s" style="font-size:10.5px">contributions</text>
<text x="${cx}" y="${cy + r + 26}" text-anchor="middle" class="s">last 12 months</text></g>`;
  return frame(495, 245, `${d.name}'s GitHub Stats`, body + ring, `GitHub stats: ${d.stars} stars, ${d.commitsYear} commits in the last 12 months, ${d.prs} pull requests`);
}

function streakCard(d) {
  const s = streaks(d.days);
  const col = (x, big, label, sub, color, delay) => `<g class="f" style="animation-delay:${delay}s">
<text x="${x}" y="108" text-anchor="middle" class="big" fill="${color}">${big}</text>
<text x="${x}" y="140" text-anchor="middle" class="l" style="fill:${C.text}">${esc(label)}</text>
<text x="${x}" y="162" text-anchor="middle" class="s">${esc(sub)}</text></g>`;
  const r = 40, cx = 247.5, cy = 98, circ = 2 * Math.PI * r;
  const mid = `<g class="f" style="animation-delay:.35s">
<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${C.border}" stroke-width="6"/>
<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${C.cyan}" stroke-width="6" stroke-linecap="round" stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${circ.toFixed(1)}" transform="rotate(-90 ${cx} ${cy})"><animate attributeName="stroke-dashoffset" from="${circ.toFixed(1)}" to="0" begin=".5s" dur="1.4s" fill="freeze" calcMode="spline" keyTimes="0;1" keySplines=".2 .8 .2 1"/></circle>
<path d="M${cx} ${cy - r - 16}c5 6 9 9 9 15a9 9 0 0 1-18 0c0-4 2-6 4-8 0 4 2 6 4 6-2-5 0-9 1-13z" fill="${C.pink}"><animateTransform attributeName="transform" type="scale" values="1 1;1.06 .94;1 1" dur="1.2s" repeatCount="indefinite" additive="sum"/></path>
<text x="${cx}" y="${cy + 10}" text-anchor="middle" class="big" fill="url(#gl)">${s.current.len}</text>
<text x="${cx}" y="${cy + r + 30}" text-anchor="middle" class="l" style="fill:${C.cyan};font-weight:700">Current streak</text>
<text x="${cx}" y="${cy + r + 52}" text-anchor="middle" class="s">${s.current.len ? range(s.current.from, s.current.to) : "start one today"}</text></g>`;
  const body = `<line x1="165" y1="50" x2="165" y2="200" stroke="${C.border}"/><line x1="330" y1="50" x2="330" y2="200" stroke="${C.border}"/>
${col(82.5, fmt(s.total), "Total contributions", `${md(s.first)} – present`, C.violet, 0.2)}
${mid}
${col(412.5, s.longest.len, "Longest streak", s.longest.len ? range(s.longest.from, s.longest.to) : "–", C.pink, 0.5)}`;
  return frame(495, 245, "", body, `Contribution streak: ${s.total} total, current ${s.current.len} days, longest ${s.longest.len} days`);
}

function languagesCard(d) {
  const entries = Object.entries(d.langs).sort((a, b) => b[1].size - a[1].size);
  const total = entries.reduce((a, [, v]) => a + v.size, 0) || 1;
  const top = entries.slice(0, 8);
  const W = 1000, barX = 24, barW = W - 48;
  let x = barX;
  const segs = top.map(([n, v], i) => {
    const w = (v.size / total) * barW;
    const s = `<rect x="${x.toFixed(1)}" y="58" width="0" height="12" fill="${v.color}"><animate attributeName="width" from="0" to="${w.toFixed(1)}" begin="${(0.2 + i * 0.12).toFixed(2)}s" dur=".6s" fill="freeze"/></rect>`;
    x += w;
    return s;
  }).join("");
  const legend = top.map(([n, v], i) => {
    const cx = 24 + (i % 4) * 240, cy = 104 + Math.floor(i / 4) * 30;
    return `<g class="f" style="animation-delay:${(0.4 + i * 0.1).toFixed(2)}s"><circle cx="${cx + 6}" cy="${cy - 5}" r="6" fill="${v.color}"/><text x="${cx + 20}" y="${cy}" class="l" style="fill:${C.text}">${esc(n)}</text><text x="${cx + 200}" y="${cy}" class="v" text-anchor="end" style="font-size:13px;fill:${C.dim}">${((v.size / total) * 100).toFixed(1)}%</text></g>`;
  }).join("\n");
  const body = `<clipPath id="bar"><rect x="${barX}" y="58" width="${barW}" height="12" rx="6"/></clipPath><rect x="${barX}" y="58" width="${barW}" height="12" rx="6" fill="${C.border}"/><g clip-path="url(#bar)">${segs}</g>${legend}`;
  return frame(W, 175, "Most Used Languages", body, `Most used languages: ${top.map(([n]) => n).join(", ")}`);
}

function activityCard(d) {
  const days = [...d.yearDays].sort((a, b) => a.date.localeCompare(b.date)).slice(-60);
  const W = 1000, H = 300, L = 56, R = 24, T = 60, B = 50;
  const max = Math.max(4, ...days.map((x) => x.contributionCount));
  const step = Math.ceil(max / 4);
  const ymax = step * 4;
  const px = (i) => L + (i * (W - L - R)) / Math.max(1, days.length - 1);
  const py = (v) => H - B - (v / ymax) * (H - T - B);
  const pts = days.map((x, i) => [px(i), py(x.contributionCount)]);
  // Smooth path (Catmull-Rom to Bezier).
  let path = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, Math.min(H - B, p1[1] + (p2[1] - p0[1]) / 6)];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, Math.min(H - B, p2[1] - (p3[1] - p1[1]) / 6)];
    path += ` C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  const area = `${path} L${px(days.length - 1).toFixed(1)} ${H - B} L${L} ${H - B}Z`;
  const grid = [0, 1, 2, 3, 4].map((k) => {
    const v = k * step, y = py(v);
    return `<line x1="${L}" y1="${y.toFixed(1)}" x2="${W - R}" y2="${y.toFixed(1)}" stroke="${C.border}" stroke-dasharray="${k ? "3 5" : "0"}"/><text x="${L - 10}" y="${(y + 4).toFixed(1)}" class="s" text-anchor="end">${v}</text>`;
  }).join("");
  const xl = days.map((x, i) => (i % 7 === 0 ? `<text x="${px(i).toFixed(1)}" y="${H - B + 22}" class="s" text-anchor="middle">${new Date(x.date + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}</text>` : "")).join("");
  const dots = pts.map(([x, y], i) => (days[i].contributionCount ? `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="0" fill="${C.pink}"><animate attributeName="r" from="0" to="3.2" begin="${(0.4 + (i / pts.length) * 2).toFixed(2)}s" dur=".3s" fill="freeze"/></circle>` : "")).join("");
  const sum = days.reduce((a, x) => a + x.contributionCount, 0);
  const body = `<defs><linearGradient id="ar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.purple}" stop-opacity=".45"/><stop offset="1" stop-color="${C.purple}" stop-opacity="0"/></linearGradient>
<clipPath id="rev"><rect x="0" y="0" width="0" height="${H}"><animate attributeName="width" from="0" to="${W}" begin=".3s" dur="2.4s" fill="freeze" calcMode="spline" keyTimes="0;1" keySplines=".3 .6 .3 1"/></rect></clipPath></defs>
<text x="${W - 24}" y="38" text-anchor="end" class="s">${sum} contributions in the last ${days.length} days</text>
${grid}${xl}
<g clip-path="url(#rev)"><path d="${area}" fill="url(#ar)"/><path d="${path}" fill="none" stroke="${C.cyan}" stroke-width="2.5" stroke-linejoin="round"/></g>
${dots}`;
  return frame(W, H, "Contribution Activity", body, `Contribution activity graph: ${sum} contributions in the last ${days.length} days`);
}

const data = MOCK ? mockData() : await fetchData(LOGIN);
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, "stats.svg"), statsCard(data));
writeFileSync(join(OUT, "streak.svg"), streakCard(data));
writeFileSync(join(OUT, "languages.svg"), languagesCard(data));
writeFileSync(join(OUT, "activity.svg"), activityCard(data));
const s = streaks(data.days);
console.log(`Wrote stats for ${data.name}: ${data.repos} repos, ${data.stars} stars, ${s.total} total contributions, ${Object.keys(data.langs).length} languages.`);
