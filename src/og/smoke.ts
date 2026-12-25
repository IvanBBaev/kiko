import type { OgImageRenderer } from '../core/ports.js';

type OgCard = Parameters<OgImageRenderer['render']>[0];

export const OG_SMOKE_WARNING =
  'OG image smoke render failed at startup; Open Graph images may be unavailable. Check that the satori and ' +
  '@resvg/resvg-js native dependencies are installed for this platform and libc (reinstall inside the target image).';

export const OG_SMOKE_CARD = {
  title: 'OG smoke render',
  summary: 'Synthetic card rendered once at startup to verify native image dependencies.',
  kind: 'site',
  sourceCount: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
} satisfies OgCard;

/**
 * Renders one fixed synthetic card to surface native binary/libc mismatches early.
 * Never rejects; on failure emits exactly one sanitized warning (no raw error or data).
 */
export async function runOgSmokeRender(
  renderer: Pick<OgImageRenderer, 'render'>,
  warn: (message: string) => void,
): Promise<void> {
  try {
    await renderer.render(OG_SMOKE_CARD);
  } catch {
    warn(OG_SMOKE_WARNING);
  }
}
