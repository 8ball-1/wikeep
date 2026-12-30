import { strToU8, zipSync, type Zippable } from 'fflate';
import TurndownService from 'turndown';
// @ts-expect-error this small library has no types
import { gfm } from 'turndown-plugin-gfm';

/** Turns Word and HTML files into Markdown here in the browser, so the server never has to open them. */
export async function toZip(files: File[]): Promise<Blob> {
  const out: Zippable = {};
  const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', emDelimiter: '*' });
  td.use(gfm);
  td.remove(['script', 'style', 'noscript', 'iframe', 'object']);
  const taken = new Set<string>();
  for (const f of files) {
    const name = f.name.replace(/\.[^.]+$/, '');
    // "Plan.docx" and "plan.html" become "Plan" and "plan 2", so neither replaces the other or its pictures.
    let base = name;
    for (let n = 2; taken.has(base.toLowerCase()); n++) base = `${name} ${n}`;
    taken.add(base.toLowerCase());
    if (/\.(md|markdown|txt)$/i.test(f.name)) { out[`${base}.md`] = new Uint8Array(await f.arrayBuffer()); continue; }
    let source: string;
    if (/\.docx$/i.test(f.name)) {
      const mammoth = (await import('mammoth')).default;
      let n = 0;
      const r = await mammoth.convertToHtml({ arrayBuffer: await f.arrayBuffer() }, {
        convertImage: mammoth.images.imgElement(async (image) => { const picture = `${base}-${++n}.${image.contentType.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png'}`; out[`pictures/${picture}`] = Uint8Array.from(atob(await image.read('base64')), (c) => c.charCodeAt(0)); return { src: `pictures/${encodeURIComponent(picture)}` }; }),
      });
      source = r.value;
    } else source = await f.text();
    const doc = new DOMParser().parseFromString(source, 'text/html');
    // Word puts table headings in the first row without marking them, which Markdown needs.
    for (const row of doc.querySelectorAll('table')) { const first = row.querySelector('tr'); if (first && !row.querySelector('th')) for (const c of [...first.children]) { const th = doc.createElement('th'); th.append(...c.childNodes); c.replaceWith(th); } }
    for (const p of doc.querySelectorAll('td p, th p')) p.replaceWith(...p.childNodes, ' ');
    const main = doc.querySelector('main, article, #main-content') ?? doc.body;
    // A title that only repeats the file name would undo the number.
    const title = base !== name && doc.title.trim().toLowerCase() === name.toLowerCase() ? '' : doc.title.trim();
    out[`${base}.md`] = strToU8(`${title && !/\.docx$/i.test(f.name) ? `---\ntitle: ${JSON.stringify(title)}\n---\n\n` : ''}${td.turndown(main as HTMLElement)}\n`);
  }
  return new Blob([zipSync(out, { level: 1 }) as Uint8Array<ArrayBuffer>], { type: 'application/zip' });
}
