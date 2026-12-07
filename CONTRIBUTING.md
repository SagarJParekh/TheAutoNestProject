# Working on Athena Autonest

A short guide for anyone changing the code. The README describes what the tool does; this file describes how to change it safely.

## Set up

You need Node.js 22 or newer.

```bash
npm install
npm run dev        # the app at http://localhost:5173, reloads as you edit
```

## Before you push

Run the same three checks the automatic check runs:

```bash
npm run typecheck  # TypeScript, no output files
npm test           # unit tests (vitest), about a minute
npm run build      # type check + production build into dist/
```

All three must pass. If a test fails, fix the code or the test; do not skip or delete a test to get a green run.

## How changes get in

1. Make a branch from the latest default branch. Name it after the change, for example `fix-stl-import-name`.
2. Commit in small steps, each with a message that says what changed and why.
3. Push the branch and open a pull request.
4. The **Checks** workflow (`.github/workflows/ci.yml`) runs the type check, the tests and a production build on every push and every pull request. Wait for the green tick.
5. Ask the other person to read the change, then merge.

Two people working at once: pull the default branch into your branch before you open the pull request, so conflicts are solved on your side.

## Where things live

| Folder | What is in it |
| --- | --- |
| `src/geometry` | Mesh maths with no interface code: repair, cut, hollow, lattice, nesting, supports. Most tests cover this folder. |
| `src/loaders`, `src/exporters` | Reading and writing part files (STL, 3MF, OBJ, STEP, SLC, CLS and others). |
| `src/workers` | Web Workers that run the heavy geometry off the main thread. |
| `src/state` | The store (`store.ts`), the actions the interface calls, undo history, appearance settings. |
| `src/viewer` | The three.js 3D view. |
| `src/ui` | React components: header and ribbon (`Toolbar.tsx`, `Ribbon.tsx`), side panels (`panels/`), Build generation (`build/`), and the one stylesheet (`styles.css`). |
| `tests` | Unit tests and small fixture files. |

## Rules of the house

- **Geometry changes need a test.** Add or extend a file in `tests/` that fails before your change and passes after it.
- **Never commit customer part files** (`.x_t`, `.step`, `.stl` from real jobs). Test fixtures are small shapes made for the purpose.
- **Units are millimetres and Z is up**, everywhere.
- **Nothing is uploaded.** Files are read and processed in the browser. Do not add a network call that sends part data anywhere.
- **Destructive tools show a preview** with Apply and Cancel, and every change is one undo step.

## Interface and wording

The look follows the Imaginarium brand: paper, ink and one blue, Archivo for headings and Inter for text. The interface is built for people who read it all day, so:

- Text is 16 px by default and never under 13 px. Buttons and fields in the panels are 34 px tall or more.
- Colours, corner radii and fonts come from the variables at the top of `src/ui/styles.css`. Use them; do not write a new colour into a component.
- Check a new panel in both interfaces (paper and ink), at the Larger text size, and in a 1280 px wide window. Nothing may overlap and no label may be cut.
- Wording is plain British English, written for the person at the printer. No exclamation marks.

## Third-party code and fonts

List any new library, font or image in `THIRD_PARTY_NOTICES.md` with its licence.
