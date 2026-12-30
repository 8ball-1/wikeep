import '@excalidraw/excalidraw/index.css';
import { Excalidraw, exportToSvg, loadFromBlob } from '@excalidraw/excalidraw';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';

/** Opens the drawing board over the page. Resolves with the finished picture, or null if they closed it. */
export async function drawing(existing: string | null, o: { dark: boolean; language: string; words: { done: string; cancel: string; leave: string } }): Promise<File | null> {
  const start = existing ? await fetch(existing).then((r) => r.blob()).then((b) => loadFromBlob(new Blob([b], { type: 'image/svg+xml' }), null, null)).catch(() => null) : null;
  const veil = document.createElement('div');
  veil.className = 'draw';
  veil.setAttribute('role', 'dialog');
  veil.setAttribute('aria-modal', 'true');
  const board = document.createElement('div');
  board.className = 'draw-board';
  const bar = document.createElement('div');
  bar.className = 'draw-bar';
  const button = (text: string, kind: string) => { const b = document.createElement('button'); b.type = 'button'; b.className = kind; b.textContent = text; bar.append(b); return b; };
  const cancel = button(o.words.cancel, '');
  const done = button(o.words.done, 'primary');
  veil.append(bar, board);
  document.body.append(veil);
  let api: any = null;
  const pen = { currentItemFontFamily: 2, currentItemRoughness: 0 };
  const root = createRoot(board);
  root.render(createElement(Excalidraw as any, {
    excalidrawAPI: (a: any) => { api = a; }, theme: o.dark ? 'dark' : 'light', langCode: ({ de: 'de-DE', es: 'es-ES', fr: 'fr-FR', hi: 'hi-IN', ja: 'ja-JP', pt: 'pt-BR', zh: 'zh-CN' } as Record<string, string>)[o.language] ?? 'en',
    initialData: start ? { elements: start.elements, files: start.files, appState: { ...pen, viewBackgroundColor: start.appState?.viewBackgroundColor ?? '#ffffff' }, scrollToContent: true } : { appState: pen },
    UIOptions: { canvasActions: { loadScene: false, saveToActiveFile: false, export: false, toggleTheme: false } }, autoFocus: true, aiEnabled: false,
  }));
  return new Promise((finish) => {
    const close = (f: File | null) => { root.unmount(); veil.remove(); finish(f); };
    const changed = () => { const e = api?.getSceneElements() ?? []; return e.length !== (start?.elements.length ?? 0) || e.some((x: any, i: number) => x.version !== start?.elements[i]?.version); };
    cancel.onclick = () => {
      if (!changed() || cancel.dataset.sure) { close(null); return; }
      cancel.dataset.sure = '1';
      cancel.textContent = o.words.leave;
      cancel.className = 'danger';
    };
    done.onclick = async () => {
      const elements = api?.getSceneElements() ?? [];
      if (!elements.length) { close(null); return; }
      done.disabled = true;
      const svg = await exportToSvg({ elements, files: api.getFiles(), appState: { exportBackground: true, viewBackgroundColor: api.getAppState().viewBackgroundColor, exportEmbedScene: true, exportWithDarkMode: false }, exportPadding: 16 });
      close(new File([new XMLSerializer().serializeToString(svg)], 'drawing.svg', { type: 'image/svg+xml' }));
    };
  });
}
