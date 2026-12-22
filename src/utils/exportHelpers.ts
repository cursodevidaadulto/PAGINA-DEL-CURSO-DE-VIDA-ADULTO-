import { toPng } from 'html-to-image';

function sanitizeFileName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
}

/**
 * Exports a DOM node (chart, card, ranking, or table) to a crisp PNG file.
 * Automatically ignores elements marked with `data-export-ignore="true"`
 * and temporarily expands scroll containers so nothing gets clipped.
 */
export async function downloadElementAsPng(
  element: HTMLElement | null,
  fileName: string,
  options?: { backgroundColor?: string; expandScroll?: boolean }
): Promise<void> {
  if (!element) return;

  const bg = options?.backgroundColor ?? '#FFFFFF';
  const expandScroll = options?.expandScroll ?? false;

  const scrollSnapshots: Array<{
    el: HTMLElement;
    maxHeight: string;
    overflow: string;
    overflowY: string;
    overflowX: string;
  }> = [];

  if (expandScroll) {
    const candidates = [element, ...Array.from(element.querySelectorAll<HTMLElement>('*'))];
    for (const el of candidates) {
      const style = window.getComputedStyle(el);
      if (
        style.overflowY === 'auto' ||
        style.overflowY === 'scroll' ||
        style.overflowX === 'auto' ||
        style.overflowX === 'scroll' ||
        style.maxHeight !== 'none'
      ) {
        if (el.scrollHeight > el.clientHeight + 2 || el.scrollWidth > el.clientWidth + 2) {
          scrollSnapshots.push({
            el,
            maxHeight: el.style.maxHeight,
            overflow: el.style.overflow,
            overflowY: el.style.overflowY,
            overflowX: el.style.overflowX,
          });
          el.style.maxHeight = 'none';
          el.style.overflow = 'visible';
          el.style.overflowY = 'visible';
          el.style.overflowX = 'visible';
        }
      }
    }
  }

  try {
    // Allow layout reflow if scroll containers were expanded
    if (scrollSnapshots.length > 0) {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }

    const dataUrl = await toPng(element, {
      cacheBust: true,
      pixelRatio: 2,
      backgroundColor: bg,
      skipFonts: false,
      filter: (node) => {
        if (node instanceof HTMLElement && node.dataset?.exportIgnore === 'true') {
          return false;
        }
        return true;
      },
    });

    const link = document.createElement('a');
    link.download = `${sanitizeFileName(fileName) || 'descarga'}.png`;
    link.href = dataUrl;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } finally {
    for (const snap of scrollSnapshots) {
      snap.el.style.maxHeight = snap.maxHeight;
      snap.el.style.overflow = snap.overflow;
      snap.el.style.overflowY = snap.overflowY;
      snap.el.style.overflowX = snap.overflowX;
    }
  }
}

/**
 * Exports tabular data to a UTF-8 CSV file (with BOM so Excel renders accents cleanly).
 */
export function downloadRowsAsCsv(
  rows: Array<Record<string, string | number | boolean | null | undefined>>,
  fileName: string
): void {
  if (!rows || rows.length === 0) return;

  const headers = Object.keys(rows[0]);
  const escapeCell = (val: string | number | boolean | null | undefined): string => {
    const str = val === null || val === undefined ? '' : String(val);
    if (/[",\n\r;]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines = [
    headers.map(escapeCell).join(','),
    ...rows.map((row) => headers.map((h) => escapeCell(row[h])).join(',')),
  ];

  const csvContent = `\uFEFF${lines.join('\r\n')}`;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${sanitizeFileName(fileName) || 'tabla'}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
