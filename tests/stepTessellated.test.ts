import { describe, expect, it } from 'vitest';
import { importFile } from '../src/loaders/pipeline';
import { readTessellatedStep } from '../src/loaders/stepTess';
import { computeBounds, isWatertight, meshVolume } from '../src/geometry';

const head = (schema = 'AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 1 1 4 }') =>
  `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.stp','2026-12-02T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('${schema}'));\nENDSEC;\nDATA;\n`;
const tail = 'ENDSEC;\nEND-ISO-10303-21;\n';
const CUBE_PTS = '((0.,0.,0.),(10.,0.,0.),(10.,10.,0.),(0.,10.,0.),(0.,0.,10.),(10.,0.,10.),(10.,10.,10.),(0.,10.,10.))';
const CUBE_TRIS = '((1,3,2),(1,4,3),(5,6,7),(5,7,8),(1,2,6),(1,6,5),(2,3,7),(2,7,6),(3,4,8),(3,8,7),(4,1,5),(4,5,8))';
const units = (length: string) => `#10=${length};
#11=(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.));
#12=(NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT());
#13=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-05),#10,'distance_accuracy_value','');
#14=(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#13)) GLOBAL_UNIT_ASSIGNED_CONTEXT((#10,#11,#12)) REPRESENTATION_CONTEXT('',''));
`;
const product = (n: number, name: string, rep: number) => `#${n}=PRODUCT('${name}','${name}','',(#3));
#${n + 1}=PRODUCT_DEFINITION_FORMATION('','',#${n});
#${n + 2}=PRODUCT_DEFINITION('design','',#${n + 1},#6);
#${n + 3}=PRODUCT_DEFINITION_SHAPE('','',#${n + 2});
#${n + 4}=SHAPE_DEFINITION_REPRESENTATION(#${n + 3},#${rep});
`;
const ctx = `#1=APPLICATION_CONTEXT('managed model based 3d engineering');
#3=PRODUCT_CONTEXT('',#1,'mechanical');
#6=PRODUCT_DEFINITION_CONTEXT('part definition',#1,'design');
`;

/** A 10 mm cube made of triangles. */
const cubeMM = () =>
  head() + ctx + units('(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.))') + product(30, 'Cube', 20) +
  `#20=TESSELLATED_SHAPE_REPRESENTATION('',(#21),#14);
#21=TESSELLATED_SOLID('',(#23),$);
#22=COORDINATES_LIST('',8,${CUBE_PTS});
#23=TRIANGULATED_FACE('',#22,0,(),$,(1,2,3,4,5,6,7,8),${CUBE_TRIS});
` + tail;

/**
 * A 1 inch cube (strips and fans), placed twice in an assembly: at the origin and 3 inches along X turned 90° about Z.
 */
const cubeInchAssembly = () =>
  head() + ctx +
  units("(CONVERSION_BASED_UNIT('INCH',#9) LENGTH_UNIT() NAMED_UNIT(#8))") +
  `#7=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.));
#8=DIMENSIONAL_EXPONENTS(1.,0.,0.,0.,0.,0.,0.);
#9=LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#7);
` + product(30, 'Assembly', 40) + product(35, 'Block', 20) +
  `#40=SHAPE_REPRESENTATION('',(#41,#42,#43),#14);
#41=AXIS2_PLACEMENT_3D('',#44,$,$);
#42=AXIS2_PLACEMENT_3D('',#44,$,$);
#43=AXIS2_PLACEMENT_3D('',#45,#46,#47);
#44=CARTESIAN_POINT('',(0.,0.,0.));
#45=CARTESIAN_POINT('',(3.,0.,0.));
#46=DIRECTION('',(0.,0.,1.));
#47=DIRECTION('',(0.,1.,0.));
#48=AXIS2_PLACEMENT_3D('',#44,$,$);
#49=ITEM_DEFINED_TRANSFORMATION('','',#48,#42);
#50=ITEM_DEFINED_TRANSFORMATION('','',#48,#43);
#51=(REPRESENTATION_RELATIONSHIP('','',#20,#40) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#49) SHAPE_REPRESENTATION_RELATIONSHIP());
#52=(REPRESENTATION_RELATIONSHIP('','',#20,#40) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#50) SHAPE_REPRESENTATION_RELATIONSHIP());
#20=TESSELLATED_SHAPE_REPRESENTATION('Block',(#21),#14);
#21=TESSELLATED_SHELL('',(#23,#24),$);
#22=COORDINATES_LIST('',8,((0.,0.,0.),(1.,0.,0.),(1.,1.,0.),(0.,1.,0.),(0.,0.,1.),(1.,0.,1.),(1.,1.,1.),(0.,1.,1.)));
#23=COMPLEX_TRIANGULATED_FACE('',#22,0,(),$,(),((1,4,2,3)),((5,6,7,8)));
#24=COMPLEX_TRIANGULATED_FACE('',#22,0,(),$,(),((5,1,6,2,7,3,8,4,5,1)),());
` + tail;

const ctxOf = (fileName: string) => ({ fileName, onProgress: () => {}, warn: () => {}, cadQuality: 'fine' as const });
const bytes = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;

describe('STEP files with triangulated shapes (AP242 tessellated)', () => {
  it('imports a triangulated part', async () => {
    const [b, ...rest] = await importFile(bytes(cubeMM()), ctxOf('cube.stp'));
    expect(rest).toHaveLength(0);
    expect(b.name).toBe('Cube');
    expect(Math.abs(meshVolume(b.mesh))).toBeCloseTo(1000, 3);
    expect(isWatertight(b.mesh)).toBe(true);
  }, 60000);

  it('reads strips and fans, inches, and the placements of an assembly', () => {
    const bodies = readTessellatedStep(cubeInchAssembly(), 'asm');
    expect(bodies).toHaveLength(2);
    const vols = bodies.map((b) => Math.abs(meshVolume({ positions: b.positions, indices: b.indices! })));
    for (const v of vols) expect(v).toBeCloseTo(25.4 ** 3, 0);
    const boxes = bodies.map((b) => computeBounds(b.positions)).sort((a, b) => a.min[0] - b.min[0]);
    // the first at the origin, the second 3 inches along X and turned 90° about Z (so it spans −1…0 in X from there)
    expect(boxes[0].min.map((v) => +v.toFixed(3))).toEqual([0, 0, 0]);
    expect(boxes[0].max.map((v) => +v.toFixed(3))).toEqual([25.4, 25.4, 25.4]);
    expect(boxes[1].min.map((v) => +v.toFixed(3))).toEqual([50.8, 0, 0]);
    expect(boxes[1].max.map((v) => +v.toFixed(3))).toEqual([76.2, 25.4, 25.4]);
  });
});
