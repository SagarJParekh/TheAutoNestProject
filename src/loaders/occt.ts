import type { ImportedBody, LoaderContext, LoaderModule } from './types';
import { CAD_QUALITY, ImportError } from './types';
import { hasTessellation, readTessellatedStep } from './stepTess';

/* eslint-disable @typescript-eslint/no-explicit-any */
let occtPromise: Promise<any> | null = null;

async function getOcct(ctx: LoaderContext): Promise<any> {
  if (!occtPromise) {
    occtPromise = (async () => {
      const mod: any = await import('occt-import-js');
      const factory = mod.default ?? mod;
      const url = ctx.wasmUrls?.occt;
      return factory(url ? { locateFile: () => url } : undefined);
    })();
    occtPromise.catch(() => (occtPromise = null));
  }
  return occtPromise;
}

export async function readCad(kind: 'step' | 'iges' | 'brep', buffer: ArrayBuffer, ctx: LoaderContext): Promise<ImportedBody[]> {
  ctx.onProgress(0.05, 'Loading OpenCascade');
  const occt = await getOcct(ctx);
  const q = CAD_QUALITY[ctx.cadQuality ?? 'fine'];
  ctx.onProgress(0.2, `Tessellating (${q.label})`);
  const params = {
    linearUnit: 'millimeter',
    linearDeflectionType: 'bounding_box_ratio',
    linearDeflection: q.linearDeflection,
    angularDeflection: q.angularDeflection,
  };
  const data = new Uint8Array(buffer);
  const base = ctx.fileName.replace(/\.[^.]+$/, '');
  // STEP with triangulated shapes only (AP242 tessellated geometry): OpenCascade here reads none of it
  const tessellated = () => {
    if (kind !== 'step') return null;
    const text = new TextDecoder('latin1').decode(data);
    if (!hasTessellation(text)) return null;
    ctx.onProgress(0.6, 'Reading triangulated STEP shapes');
    const bodies = readTessellatedStep(text, base);
    return bodies.length ? bodies : null;
  };
  let res: any;
  try {
    res =
      kind === 'step' ? occt.ReadStepFile(data, params) : kind === 'iges' ? occt.ReadIgesFile(data, params) : occt.ReadBrepFile(data, params);
  } catch (e) {
    const t = tessellated();
    if (t) return t;
    throw new ImportError(`OpenCascade stopped while reading this ${kind.toUpperCase()} file (${(e as Error).message || 'out of memory?'}); try the Draft import quality, or a smaller file`);
  }
  if (!res || !res.success || !(res.meshes ?? []).some((m: any) => m.index?.array?.length)) {
    const t = tessellated();
    if (t) return t;
  }
  if (!res || !res.success)
    throw new ImportError(
      kind === 'step'
        ? 'OpenCascade could not read this STEP file. If it is an assembly whose parts are in separate files, export it again as one file (all parts in the file); otherwise export it again as STEP AP214 or AP242'
        : `OpenCascade could not read this ${kind.toUpperCase()} file`,
    );
  const bodies: ImportedBody[] = [];
  (res.meshes ?? []).forEach((m: any, i: number) => {
    const pos = m.attributes?.position?.array;
    const idx = m.index?.array;
    if (!pos || !idx || idx.length === 0) return;
    bodies.push({ name: m.name || `${base} ${i + 1}`, positions: Float32Array.from(pos), indices: Uint32Array.from(idx) });
  });
  if (!bodies.length) throw new ImportError(`${kind.toUpperCase()} file contains no solid or surface geometry`);
  return bodies;
}

export const stepLoader: LoaderModule = {
  id: 'step',
  label: 'STEP',
  extensions: ['step', 'stp'],
  load: (b, c) => readCad('step', b, c),
};

export const igesLoader: LoaderModule = {
  id: 'iges',
  label: 'IGES',
  extensions: ['iges', 'igs'],
  load: (b, c) => readCad('iges', b, c),
};

export const brepLoader: LoaderModule = {
  id: 'brep',
  label: 'OpenCascade BREP',
  extensions: ['brep', 'brp'],
  load: (b, c) => readCad('brep', b, c),
};
