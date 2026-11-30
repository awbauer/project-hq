import type { Child } from 'hono/jsx';
import { raw } from 'hono/html';

const CSS = `
:root{--bg:#f7f7f5;--card:#fff;--fg:#1c1c1a;--muted:#6b6b66;--line:#e4e4df;--accent:#2f5bd3;--red:#d4402b;--amber:#d98a00;--green:#2e9e5b;--chip:#efefea}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--card:#1d1d1b;--fg:#ececea;--muted:#9a9a93;--line:#2e2e2b;--accent:#7d9cf0;--chip:#2a2a27}}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif;background:var(--bg);color:var(--fg)}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
header{display:flex;gap:18px;align-items:center;padding:12px 24px;border-bottom:1px solid var(--line);background:var(--card);position:sticky;top:0;z-index:2;flex-wrap:wrap}
header .brand{font-weight:700;letter-spacing:-.01em;color:var(--fg)}header nav{display:flex;gap:14px;flex-wrap:wrap}header nav a{color:var(--muted)}header nav a.on{color:var(--fg);font-weight:600}
.count{background:var(--red);color:#fff;border-radius:9px;padding:0 7px;font-size:12px;margin-left:4px}
main{max-width:1080px;margin:0 auto;padding:24px}
h1{font-size:22px;margin:0 0 16px}h2{font-size:16px;margin:28px 0 10px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin-bottom:12px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(310px,1fr));gap:12px}
.muted{color:var(--muted)}.small{font-size:13px}.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.dot{width:10px;height:10px;border-radius:50%;display:inline-block;flex:none}.dot.red,.dot.blocking{background:var(--red)}.dot.yellow,.dot.soon{background:var(--amber)}.dot.green{background:var(--green)}.dot.fyi,.dot.unknown{background:var(--muted)}
.chip{background:var(--chip);border-radius:6px;padding:1px 7px;font-size:12px;color:var(--muted);white-space:nowrap}.chip.st-shipped{color:var(--green)}.chip.st-review,.chip.st-queued{color:var(--amber)}.chip.st-building,.chip.st-triaged,.chip.st-received{color:var(--accent)}
button,.btn{font:inherit;border:1px solid var(--line);background:var(--card);color:var(--fg);border-radius:7px;padding:5px 11px;cursor:pointer}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff}button.link{border:0;background:none;color:var(--muted);padding:5px 4px}
input,select,textarea{font:inherit;color:var(--fg);background:var(--bg);border:1px solid var(--line);border-radius:7px;padding:6px 9px}textarea{width:100%;min-height:70px}
form.inline{display:inline}
.quick{display:flex;gap:6px;flex:1;min-width:320px;max-width:560px;margin-left:auto}.quick input[name=text]{flex:1}
.flash{padding:9px 14px;border-radius:8px;margin-bottom:14px}.flash.ok{background:#2e9e5b22}.flash.err{background:#d4402b22}
.opts{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0 6px}.rec{font-size:13px;margin-top:6px}
table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:7px 8px;border-bottom:1px solid var(--line);vertical-align:top}th{font-size:12px;color:var(--muted);font-weight:500}
.body{white-space:pre-wrap;font-size:14px;margin-top:6px;max-height:220px;overflow:auto}
.empty{padding:40px;text-align:center;color:var(--muted)}
kbd{border:1px solid var(--line);border-radius:4px;padding:0 4px;font-size:11px}
`;

export function Layout(props: {
  title: string;
  nav: string;
  inboxCount?: number;
  flash?: { ok?: string; err?: string };
  projects?: { repo: string; name: string }[];
  children: Child;
}) {
  const link = (href: string, label: string, key: string, extra?: Child) => (
    <a href={href} class={props.nav === key ? 'on' : ''}>
      {label}
      {extra}
    </a>
  );
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{props.title} · project-hq</title>
        <style>{raw(CSS)}</style>
      </head>
      <body>
        <header>
          <a class="brand" href="/">
            project-hq
          </a>
          <nav>
            {link('/', 'Inbox', 'inbox', props.inboxCount ? <span class="count">{props.inboxCount}</span> : null)}
            {link('/projects', 'Projects', 'projects')}
            {link('/requests', 'Requests', 'requests')}
            {link('/new', 'New idea', 'new')}
            {link('/settings', 'Settings', 'settings')}
          </nav>
          {props.projects?.length ? (
            <form class="quick" method="post" action="/ui/requests">
              <select name="project" aria-label="Project">
                {props.projects.map((p) => (
                  <option value={p.repo}>{p.name}</option>
                ))}
              </select>
              <input name="text" id="quick" placeholder="Request a change…  ⌘K" autocomplete="off" required />
              <button class="primary">Send</button>
            </form>
          ) : null}
        </header>
        <main>
          {props.flash?.ok ? <div class="flash ok">{props.flash.ok}</div> : null}
          {props.flash?.err ? <div class="flash err">{props.flash.err}</div> : null}
          {props.children}
        </main>
        <script>
          {raw(
            `document.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&e.key==='k'){const q=document.getElementById('quick');if(q){e.preventDefault();q.focus()}}})`,
          )}
        </script>
      </body>
    </html>
  );
}

export function ago(iso: string | null | undefined) {
  if (!iso) return '-';
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 90) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  if (s < 129600) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}
