// ```board
// # To do
// - Write the announcement @Mia
// # Done
// - Pick a name
// ```
function draw(el, text) {
  let column = null;
  for (const line of text.split('\n')) {
    const head = /^#+\s+(.+)$/.exec(line);
    const card = /^\s*[-*]\s+(?:\[([ xX])\]\s+)?(.+)$/.exec(line);
    if (head) {
      column = document.createElement('section');
      const h = document.createElement('h4');
      h.textContent = head[1];
      column.append(h);
      el.append(column);
    } else if (card) {
      if (!column) throw new Error('Start with a column, like "# To do".');
      const c = document.createElement('div');
      c.className = `card${/x/i.test(card[1] ?? '') ? ' done' : ''}`;
      for (const part of card[2].split(/([@#][\p{L}\p{N}_-]+)/u)) { if (/^[@#]./.test(part)) { const s = document.createElement('small'); s.textContent = part; c.append(s); } else c.append(part); }
      column.append(c);
    }
  }
  if (!el.children.length) throw new Error('Start with a column, like "# To do".');
  for (const s of el.children) { const n = document.createElement('span'); n.textContent = s.querySelectorAll('.card').length; s.querySelector('h4').append(' ', n); }
}
export default (quillhouse) => quillhouse.block('board', { title: 'Board', detail: 'Columns of cards', sample: '# To do\n- First card\n- Second card @someone\n# Doing\n# Done\n- [x] Finished card', draw });
