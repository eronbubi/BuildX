'use strict';
// The card in the chat: a small HTML fragment for Claude's show_widget tool. Claude has to repeat
// it, so it stays short. Flat colors only, and theme variables for light and dark mode.

const BRAND = 'BuildX Plugin by Convergent';
const COLORS = {
  orange: '#f47230', violet: '#6a4ce2', green: '#00b894', blue: '#257de0', pink: '#ee7fac', yellow: '#f2a600', red: '#ec4647',
};

const html = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const json = (x) => JSON.stringify(x).replace(/</g, '\\u003c');

const widths = (values) => {
  const max = Math.max(...values) || 1;
  return values.map((v) => (v > 0 ? Math.max(2, Math.round((100 * v) / max)) : 0));
};

// parts: [label, share in percent, value, color]          the ring and its legend
// tiles: [icon, color, label, value]
// chart: { title, bars: [[hover text, height in percent]] }   the highest bar is orange
// bars:  { title, rows: [[label, width in percent, value]] }
// facts: [label, value]
// sections (ultracore): [title, icon, facts, lists, heat], lists: [title, [[label, number, shown text]]],
//   heat: one string per weekday with a digit from 0 to 9 for each hour
function widget({ title, total, parts, tiles, chart, bars, facts, foot, sections = [] }) {
  let offset = 25; // start at the top
  const ring = parts.filter((p) => p[1] >= 0.5).map(([, share, , color]) => {
    const length = Math.max(0.3, share - 0.8);
    const arc = `<circle r="15.9" cx="20" cy="20" stroke="${color}" stroke-dasharray="${length.toFixed(1)} ${(100 - length).toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}"/>`;
    offset -= share;
    return arc;
  }).join('');
  const heading = (text) => `<div class="m" style="margin:18px 0 8px">${html(text)}</div>`;
  const data = { c: chart ? chart.bars : [], b: bars ? bars.rows : [], ...(sections.length ? { s: sections } : {}) };
  return '<style>#bx{background:var(--surface-2);border:0.5px solid var(--border);border-radius:12px;padding:20px;font-size:13px}'
    + '#bx .m{color:var(--text-secondary);font-size:13px}#bx .g{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px}'
    + '#bx .t{border-radius:8px;padding:10px 12px}#bx .t b{display:block;font-size:20px;font-weight:500}#bx .r{display:flex;align-items:center;gap:8px;padding:3px 0}</style>'
    + `<h2 class="sr-only">BuildX: ${html(title)}, ${html(total)}</h2><div id="bx">`
    + `<div style="font-size:18px;font-weight:500"><i class="ti ti-bolt" style="color:${COLORS.orange}" aria-hidden="true"></i> ${BRAND}</div><div class="m">${html(title)}</div>`
    + '<div style="display:flex;flex-wrap:wrap;gap:16px 28px;align-items:center;margin:16px 0 18px">'
    + `<svg viewBox="0 0 40 40" width="180" height="180" fill="none" stroke-width="5" aria-hidden="true"><circle r="15.9" cx="20" cy="20" stroke="var(--border)"/>${ring}`
    + `<text x="20" y="20.5" text-anchor="middle" style="font-size:${total.length > 7 ? 4.8 : 6.2}px;font-weight:500;fill:var(--text-primary);stroke:none">${html(total)}</text><text x="20" y="24.5" text-anchor="middle" style="font-size:2.6px;fill:var(--text-secondary);stroke:none">API-Kosten</text></svg>`
    + `<div style="flex:1;min-width:230px">${parts.map(([label, share, value, color]) => `<div class="r" style="font-size:14px"><span style="width:12px;height:12px;border-radius:3px;background:${color}"></span><span style="flex:1">${label}</span><span class="m">${share > 0 && share < 1 ? '&lt;1' : Math.round(share)} %</span><span style="width:70px;text-align:right;font-weight:500">${html(value)}</span></div>`).join('')}</div></div>`
    + `<div class="g">${tiles.map(([icon, color, label, value]) => `<div class="t" style="background:${color}22"><span class="m"><i class="ti ti-${icon}" style="color:${color}" aria-hidden="true"></i> ${label}</span><b>${html(value)}</b></div>`).join('')}</div>`
    + (data.c.length > 1 ? `${heading(chart.title)}<div id="bc" style="display:flex;align-items:flex-end;gap:2px;height:90px"></div>` : '')
    + (data.b.length ? `${heading(bars.title)}<div id="bb"></div>` : '')
    + (facts.length ? `<div class="g" style="margin-top:16px;border-top:0.5px solid var(--border);padding-top:12px">${facts.map(([label, value]) => `<div><div class="m">${label}</div>${html(value)}</div>`).join('')}</div>` : '')
    + (sections.length ? '<div id="bs"></div>' : '')
    + `<div class="m" style="font-size:12px;margin-top:14px">${html(foot)}</div></div>`
    + `<script>{const D=${json(data)},K=${json(Object.values(COLORS))},S=matchMedia('(prefers-reduced-motion:reduce)').matches,E=(p,s,t)=>{const e=document.createElement('span');e.style.cssText=s;e.textContent=t||'';p.append(e);return e},A=(e,a,b,i)=>S||e.animate([a,b],{duration:700,delay:i,easing:'ease-out',fill:'backwards'});`
    + "document.querySelectorAll('#bx circle+circle').forEach((e,i)=>A(e,{strokeDasharray:'0 100'},{},i*120));"
    + "D.c.forEach(([n,h],i)=>{const e=E(bc,'flex:1;min-width:0;border-radius:3px 3px 0 0;height:'+h+'%;background:'+K[h>99?0:3]);e.title=n;A(e,{height:0},{height:h+'%'},i*12)});"
    + "D.b.forEach(([n,w,v],i)=>{const r=E(bb,'display:grid;grid-template-columns:minmax(0,3fr) minmax(0,5fr) 70px;gap:10px;align-items:center;padding:3px 0');E(r,'overflow:hidden;text-overflow:ellipsis;white-space:nowrap',n);A(E(r,'height:12px;border-radius:0 4px 4px 0;width:'+w+'%;background:'+K[i%7]),{width:0},{width:w+'%'},i*60);E(r,'text-align:right',v)})"
    + (sections.length ? SECTIONS : '')
    + '}</script>';
}

// Draws the sections of ultracore inside the script above.
const SECTIONS = ";const N=n=>String(n).replace(/\\B(?=(\\d{3})+$)/g,\"'\"),M='color:var(--text-secondary);',G=w=>'display:grid;grid-template-columns:repeat(auto-fit,minmax('+w+'px,1fr));gap:12px 22px;margin-top:14px';"
  + "D.s.forEach(([t,ic,f,ls,h],i)=>{const k=K[i%7],s=E(bs,'display:block;border-top:0.5px solid var(--border);margin-top:22px;padding-top:18px'),H=E(s,'display:flex;align-items:center;gap:10px;font-size:18px;font-weight:500'),I=E(H,'display:grid;place-items:center;width:32px;height:32px;border-radius:8px;font-size:18px;color:'+k+';background:'+k+'22');I.className='ti ti-'+ic;E(H,'',t);"
  + "const g=E(s,G(140));f.forEach(([l,v])=>{const c=E(g,'');E(c,'display:block;'+M,l);E(c,'font-size:15px;font-weight:500;overflow-wrap:anywhere',v)});"
  + "if(h){E(s,'display:block;margin-top:16px;'+M,'Anfragen nach Wochentag und Uhrzeit (0 bis 23 Uhr)');const q=E(s,'display:grid;grid-template-columns:24px repeat(24,minmax(0,1fr));gap:2px;margin-top:8px;align-items:center;font-size:11px;'+M);h.forEach((r,d)=>{E(q,'',['Mo','Di','Mi','Do','Fr','Sa','So'][d]);[...r].forEach((n,u)=>{const c=E(q,'height:16px;border-radius:3px;background:var(--border)');if(+n)E(c,'display:block;height:100%;border-radius:3px;background:'+K[0]+';opacity:'+(.1+n/10));c.title=u+' Uhr'})})}"
  + "const b=E(s,G(250));ls.forEach(([t,x],j)=>{const c=E(b,'min-width:0'),m=Math.max(...x.map(r=>r[1]));E(c,'display:block;margin-bottom:6px;'+M,t);x.forEach(([l,v,w])=>{const r=E(c,'display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 10px;padding:3px 0');E(r,'overflow:hidden;text-overflow:ellipsis;white-space:nowrap',l).title=l;E(r,'',w||N(v));E(E(r,'grid-column:1/-1;height:6px;border-radius:3px;background:var(--border)'),'display:block;height:100%;border-radius:3px;background:'+K[(i+j)%7]+';width:'+(v?Math.max(1,100*v/m):0)+'%')})})})";

module.exports = { widget, widths, COLORS, BRAND };
