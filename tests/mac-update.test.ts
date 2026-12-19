import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const { newer, parseLatest, pickZip, installedApp } = createRequire(import.meta.url)('../desktop/macUpdate.cjs');

const YML = `version: 0.2.5
files:
  - url: Athena-AutoNest-0.2.5-mac-x64.zip
    sha512: AAA==
    size: 130516685
  - url: Athena-AutoNest-0.2.5-mac-arm64.zip
    sha512: BBB==
    size: 123259829
  - url: Athena-AutoNest-0.2.5-mac-arm64.dmg
    sha512: CCC==
    size: 126972057
path: Athena-AutoNest-0.2.5-mac-x64.zip
sha512: AAA==
releaseDate: '2026-12-19T07:23:01.619Z'
`;

describe('macOS updater', () => {
  it('compares versions by number, not by text', () => {
    expect(newer('0.2.10', '0.2.9')).toBe(true);
    expect(newer('0.2.5', '0.1.3')).toBe(true);
    expect(newer('0.2.5', '0.2.5')).toBe(false);
    expect(newer('0.2.4', '0.2.5')).toBe(false);
  });

  it('reads the version and files of a release', () => {
    const r = parseLatest(YML);
    expect(r.version).toBe('0.2.5');
    expect(r.files).toHaveLength(3);
  });

  it('picks the zip for the chip of this Mac', () => {
    const { files } = parseLatest(YML);
    expect(pickZip(files, 'arm64')).toEqual({ url: 'Athena-AutoNest-0.2.5-mac-arm64.zip', sha512: 'BBB==' });
    expect(pickZip(files, 'x64').url).toBe('Athena-AutoNest-0.2.5-mac-x64.zip');
    expect(pickZip(files, 'ppc')).toBeNull();
  });

  it('does not try to replace an app run from the disk image or a hidden copy', () => {
    expect(installedApp('/Volumes/Athena AutoNest/Athena AutoNest.app/Contents/MacOS/Athena AutoNest')).toBeNull();
    expect(installedApp('/private/var/folders/x/AppTranslocation/1/d/Athena AutoNest.app/Contents/MacOS/Athena AutoNest')).toBeNull();
    expect(installedApp('/usr/bin/node')).toBeNull();
  });
});
