/**
 * Parasolid text (.x_t) import: the file is read into its nodes, converted to
 * a STEP B-rep (exact geometry) and meshed by OpenCascade like a STEP file.
 */
import type { LoaderModule } from '../types';
import { ImportError } from '../types';
import { readCad } from '../occt';
import { readXT, XTError } from './read';
import { xtToStep } from './toStep';

export { readXT } from './read';
export { xtToStep } from './toStep';

export const parasolidLoader: LoaderModule = {
  id: 'parasolid',
  label: 'Parasolid',
  extensions: ['x_t', 'xmt_txt', 'x_b', 'xmt_bin'],
  async load(buffer, ctx) {
    const bytes = new Uint8Array(buffer);
    // neutral binary files start "PS" + two zero bytes (after the header)
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 4096)));
    const name = ctx.fileName.toLowerCase();
    if (name.endsWith('.x_b') || name.endsWith('.xmt_bin') || (!head.includes('**END_OF_HEADER') && !/^\s*T\d/.test(head)))
      throw new ImportError(
        'Binary Parasolid (.x_b) cannot be read yet. Save the part as Parasolid text (.x_t) instead: in SOLIDWORKS File → Save As → Parasolid (*.x_t); in NX / Solid Edge choose the text Parasolid format.',
      );
    ctx.onProgress(0.02, 'Reading Parasolid');
    let file;
    try {
      file = readXT(new TextDecoder('latin1').decode(bytes));
    } catch (e) {
      throw new ImportError(`Could not read this Parasolid file: ${e instanceof XTError ? e.message : (e as Error).message}`);
    }
    ctx.onProgress(0.08, 'Converting the Parasolid model');
    const base = ctx.fileName.replace(/\.[^.]+$/, '');
    const conv = xtToStep(file, base);
    if (!conv.bodies.length) throw new ImportError('This Parasolid file has no solid or sheet body to import');
    for (const w of conv.warnings) ctx.warn(`Parasolid: ${w}`);
    const step = new TextEncoder().encode(conv.step);
    const bodies = await readCad('step', step.buffer as ArrayBuffer, { ...ctx, fileName: `${base}.step` });
    // keep the Parasolid file's name on the parts
    return bodies.map((b, i) => ({ ...b, name: conv.bodies[i]?.name ?? b.name }));
  },
};
