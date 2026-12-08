import { toBlob } from 'html-to-image';
import { downloadBlob, safeFilename } from './file';

/**
 * Render the board element to PNG. Covers are same-origin blob: URLs (stored
 * locally), so the canvas is never tainted. Elements marked `.no-export`
 * (controls and the list title) are left out of the image.
 */
export async function exportPng(node: HTMLElement, title: string) {
  const bg = getComputedStyle(node).backgroundColor;
  await document.fonts?.ready;
  const opts = {
    pixelRatio: 2,
    backgroundColor: bg,
    cacheBust: false,
    // The board uses padding + negative margin on screen; drop the margin in the
    // clone, and pad evenly since the title above the tiers is left out.
    style: { margin: '0', padding: '20px' },
    filter: (n: HTMLElement) => !(n.classList && n.classList.contains('no-export')),
  };
  // First pass warms html-to-image's resource cache (works around images
  // occasionally missing in the first render in some browsers).
  await toBlob(node, opts);
  const blob = await toBlob(node, opts);
  if (!blob) throw new Error('Export failed');
  downloadBlob(blob, `${safeFilename(title)}.png`);
}
