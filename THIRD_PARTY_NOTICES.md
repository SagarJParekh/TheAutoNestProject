# Third-party notices

## Parasolid (.x_t) reader

`src/loaders/xt/schema.ts` lists the node layouts of the Parasolid transmit
format's base schema (SCH_13006), as published by Siemens in the Parasolid XT
Format Reference. The table was cross-checked against the schema table of
Margo Engine (`@margoengine/brep`), which is licensed under the Apache License,
Version 2.0:

> Margo Engine
> Copyright 2026 Scott Campbell
>
> This product includes Margo Engine (https://margoengine.com) by Scott Campbell.

A copy of the Apache License, Version 2.0 is available at
https://www.apache.org/licenses/LICENSE-2.0. No other code from Margo Engine is
included; the reader, the conversion to STEP and the fillet construction are
this project's own.

Parasolid is a trademark of Siemens; it is named only to identify the file
format. This project is not affiliated with or endorsed by Siemens.

## Fonts

The interface fonts in `src/assets/brand/` are used under the SIL Open Font
License, Version 1.1 (https://openfontlicense.org):

- Inter, Copyright The Inter Project Authors
- Archivo, Copyright The Archivo Project Authors
- Caveat, Copyright The Caveat Project Authors
- Space Mono, Copyright Google Inc.

The Imaginarium logo and illustrations in the same folder belong to
Imaginarium and are not covered by this project's licence.
