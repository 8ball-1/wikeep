function parse(text) {
  const rows = [[]];
  let cell = '';
  let quoted = false;
  const first = text.split('\n')[0];
  const sep = ['\t', ';', ','].find((s) => first.includes(s)) ?? ',';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; } else if (c === '"' && !cell) quoted = true;
    else if (c === sep) { rows.at(-1).push(cell); cell = ''; } else if (c === '\n') { rows.at(-1).push(cell); cell = ''; rows.push([]); } else if (c !== '\r') cell += c;
  }
  rows.at(-1).push(cell);
  return rows.filter((r) => r.some((x) => x.trim()));
}
const number = (s) => { const t = s.replace(/[\s,€$£¥₹%]/g, ''); return t && Number.isFinite(Number(t)) ? Number(t) : null; };
function draw(el, text) {
  const [head, ...rows] = parse(text);
  if (!head) throw new Error('Paste some rows separated by commas.');
  const box = document.createElement('div');
  box.className = 'table';
  const table = document.createElement('table');
  const body = document.createElement('tbody');
  const fill = (list) => body.replaceChildren(...list.map((r) => { const tr = document.createElement('tr'); head.forEach((_, i) => { const td = document.createElement('td'); td.textContent = r[i] ?? ''; if (number(r[i] ?? '') !== null) td.className = 'right'; tr.append(td); }); return tr; }));
  const top = document.createElement('tr');
  let by = -1;
  let up = true;
  head.forEach((h, i) => {
    const th = document.createElement('th');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'link';
    b.textContent = h;
    b.onclick = () => {
      up = by === i ? !up : true;
      by = i;
      fill([...rows].sort((x, y) => { const [a, c] = [number(x[i] ?? ''), number(y[i] ?? '')]; return (a !== null && c !== null ? a - c : (x[i] ?? '').localeCompare(y[i] ?? '', undefined, { numeric: true })) * (up ? 1 : -1); }));
      for (const o of top.children) o.removeAttribute('aria-sort');
      th.setAttribute('aria-sort', up ? 'ascending' : 'descending');
    };
    th.append(b);
    top.append(th);
  });
  const thead = document.createElement('thead');
  thead.append(top);
  table.append(thead, body);
  fill(rows);
  box.append(table);
  el.append(box);
}
export default (quillhouse) => quillhouse.block('csv', { title: 'CSV table', detail: 'Sorts when you click', sample: 'Name,Price\nPen,2.50\nNotebook,4.00', draw });
