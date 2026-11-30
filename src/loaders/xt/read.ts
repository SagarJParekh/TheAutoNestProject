/**
 * Reader for Parasolid text transmit files (.x_t): the header, then a stream
 * of nodes. Each node is its type, (for a type with a variable-length last
 * field) that length, its index, then its fields in schema order. Files from
 * Parasolid 14 on name their schema as SCH_<version>_<base>_<base schema> and
 * describe, the first time each node type appears, how its layout differs from
 * the base schema (copy / delete / insert / append field edits).
 *
 * Text encoding: numbers separated by single spaces, lines wrapped anywhere (the
 * line breaks are not part of the data), chars and logicals written as single
 * characters with no space after them, '?' for a null real or vector.
 */
import { BASE_SCHEMA, USER_FIELD_TYPES, type XTField, type XTNodeType } from './schema';

export type XTValue = number | null | string | boolean | number[] | null[] | (number[] | null)[] | XTValue[];

export interface XTNode {
  type: number;
  name: string;
  index: number;
  f: Record<string, XTValue>;
}

export interface XTFile {
  modeller: string;
  schema: string;
  nodes: Map<number, XTNode>;
}

export class XTError extends Error {}

class Text {
  at = 0;
  constructor(private s: string) {}
  done() {
    return this.at >= this.s.length;
  }
  fail(msg: string): never {
    throw new XTError(`${msg} (at character ${this.at})`);
  }
  token(): string {
    const s = this.s;
    if (s[this.at] === '?') {
      this.at++;
      return '?';
    }
    const start = this.at;
    while (this.at < s.length && s[this.at] !== ' ') this.at++;
    const t = s.slice(start, this.at);
    this.at++;
    if (!t) this.fail('empty number');
    return t;
  }
  number(): number | null {
    const t = this.token();
    if (t === '?') return null;
    const v = Number(t);
    if (!Number.isFinite(v)) this.fail(`"${t.slice(0, 20)}" is not a number`);
    return v;
  }
  int(): number {
    return this.number() ?? 0;
  }
  char(): string {
    if (this.at >= this.s.length) this.fail('the file ends inside a node');
    return this.s[this.at++];
  }
  logical(): boolean {
    const c = this.char();
    if (c !== 'T' && c !== 'F') this.fail(`logical "${c}"`);
    return c === 'T';
  }
  chars(n: number): string {
    let out = '';
    for (let i = 0; i < n; i++) {
      let c = this.char();
      if (c === '\\') {
        const e = this.char();
        c = e === '0' ? '\0' : e === 'n' ? '\n' : e === 'r' ? '\r' : e;
      }
      out += c;
    }
    return out;
  }
  shortString(): string {
    return this.chars(this.int());
  }
}

function value(t: Text, type: string): XTValue {
  switch (type) {
    case 'd':
    case 'p':
    case 'u':
    case 'n':
    case 'w':
      return t.number() ?? 0;
    case 'f':
      return t.number();
    case 'c':
      return t.char();
    case 'l':
      return t.logical();
    case 'v':
    case 'h': {
      const x = t.number();
      if (x === null) return null;
      const y = t.number(), z = t.number();
      return y === null || z === null ? null : [x, y, z];
    }
    case 'i':
      return [t.number() ?? NaN, t.number() ?? NaN];
    case 'b':
      return Array.from({ length: 6 }, () => t.number() ?? NaN);
    default:
      return t.fail(`unknown field type ${type}`);
  }
}

/** A field definition in a file's schema edits: name, pointer class (0: not a pointer, then its type), count, transmit flag. */
function fieldDef(t: Text): XTField & { transmit: boolean } {
  const name = t.shortString();
  const ptr = t.int();
  const count = t.int();
  const type = ptr ? 'p' : t.shortString();
  const transmit = count !== 1 || t.logical();
  return { name, type, count, transmit };
}

/** Read a text .x_t file into its nodes. */
export function readXT(input: string): XTFile {
  const end = input.indexOf('**END_OF_HEADER');
  let body = input;
  if (end >= 0) {
    const nl = input.indexOf('\n', end);
    if (nl < 0) throw new XTError('The header does not end');
    body = input.slice(nl + 1);
  } else if (!/^\s*T\d/.test(input)) {
    throw new XTError('This is not a Parasolid text file (no header, no T flag)');
  }
  if (/^PS\0\0/.test(body) || body.charCodeAt(0) === 66) throw new XTError('Binary Parasolid (.x_b) is not supported yet: save the part as text (.x_t)');
  const t = new Text(
    body
      .split(/\r\n|\r|\n/)
      .map((l) => l.replace(/ +$/, ''))
      .join(''),
  );
  if (t.char() !== 'T') t.fail('No T flag after the header');
  const modeller = t.shortString().trim();
  const schema = t.shortString().trim();
  const m = /^SCH_(\d+)_(\d+)(?:_(\d+))?$/.exec(schema);
  if (!m) throw new XTError(`Unknown schema name "${schema}"`);
  if (Number(m[2]) < 12000) throw new XTError(`This file is from Parasolid ${Math.floor(Number(m[2]) / 1000)} (before 12): save it again from a current CAD system`);
  const edits = m[3] !== undefined;
  if (edits) t.int();
  const userFields = t.int();

  const types = new Map<number, XTNodeType>();
  const layout = (type: number): XTNodeType => {
    const known = types.get(type);
    if (known) return known;
    const base = BASE_SCHEMA.get(type);
    let out: XTNodeType;
    if (edits && !base) {
      // a node type the base schema lacks: the file describes it in full
      const n = t.int();
      const name = t.shortString();
      t.shortString();
      const fs: XTField[] = [];
      for (let i = 0; i < n; i++) {
        const f = fieldDef(t);
        if (f.transmit) fs.push(f);
      }
      out = { name, fields: fs };
    } else if (edits && base) {
      if (t.int() === 255) out = base;
      else {
        const fs: XTField[] = [];
        let k = 0;
        for (;;) {
          const op = t.char();
          if (op === 'Z') break;
          if (op === 'C') {
            const f = base.fields[k++];
            if (!f) t.fail(`schema edit copies past the fields of ${base.name}`);
            fs.push(f);
          } else if (op === 'D') k++;
          else if (op === 'I' || op === 'A') {
            const f = fieldDef(t);
            if (f.transmit) fs.push(f);
          } else t.fail(`schema edit "${op}" for ${base.name}`);
        }
        out = { name: base.name, fields: fs };
      }
    } else {
      out = base ?? t.fail(`node type ${type} is not in the schema this reader knows`);
    }
    types.set(type, out);
    return out;
  };

  const nodes = new Map<number, XTNode>();
  while (!t.done()) {
    const type = t.int();
    if (type === 1) break;
    if (!(type > 1 && type < 1000)) t.fail(`node type ${type}`);
    const lay = layout(type);
    const last = lay.fields[lay.fields.length - 1];
    const varLen = last && last.count === 1 ? t.int() : 0;
    if (varLen < 0 || varLen > 1e8) t.fail(`variable length ${varLen}`);
    const index = t.int();
    if (!(index > 0)) t.fail(`node index ${index}`);
    const f: Record<string, XTValue> = {};
    for (const fd of lay.fields) {
      if (fd.count === 0) f[fd.name] = value(t, fd.type);
      else if (fd.type === 'c') f[fd.name] = t.chars(fd.count === 1 ? varLen : fd.count);
      else {
        const n = fd.count === 1 ? varLen : fd.count;
        const arr: XTValue[] = [];
        for (let i = 0; i < n; i++) arr.push(value(t, fd.type));
        f[fd.name] = arr;
      }
    }
    if (userFields > 0 && USER_FIELD_TYPES.has(type)) for (let i = 0; i < userFields; i++) t.int();
    nodes.set(index, { type, name: lay.name, index, f });
  }
  return { modeller, schema, nodes };
}
