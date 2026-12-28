# Third-party components

Neurochess Arena's original code is licensed under GPL-3.0-only. This does not
replace the licenses or copyright notices of its dependencies, fonts, or
vendored materials.

- **Stockfish.js 19.0.2 / Stockfish:** GPLv3. The exact engine source, NNUE
  network, author notices, license, hashes and build instructions are in
  [vendor/stockfish](vendor/stockfish/REBUILD.md).
  [Supplemental notices](vendor/stockfish/SOURCE-NOTICES.txt) cover the
  third-party files inside the unchanged upstream source archive, including
  its example applications, Wikipedia chess-piece images, Lato fonts and build tools.
- **chess.js:** BSD-2-Clause. **React, React DOM, i18next,
  react-i18next, Zod and their bundled JavaScript dependencies:** MIT.
  Production web builds must include the installed copyright and license texts
  for all bundled dependencies in `THIRD-PARTY-NOTICES.md`. Link that generated
  file from `licensing.html`. Ship these [repository notices](docs/licensing.md#public-release-files)
  separately as `THIRD_PARTY_NOTICES.md`.
- **Server and development dependencies:** their installed license files and
  notices remain authoritative. Exact versions are pinned in `package-lock.json`.
  Do not infer a redistribution license from whether npm labels a package as
  a development dependency. Any future downloadable container release needs
  an inventory of the final image, including its OS and runtime components.

## Upstream JavaScript sources

The [application source archive](docs/licensing.md#website-source-offer) must
include the project's own build sources. Some npm packages contain generated
files, so the lockfile alone cannot supply their upstream preferred sources.
The table maps pinned JavaScript versions to source and build scripts using
the npm releases' `gitHead` metadata. Check [web build availability](docs/roadmap.md#phase-6--frontend-redesign)
and verify the inventory against the actual bundle before release.

| Pinned package versions        | Upstream source archive                                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| react@19.3.1, react-dom@19.3.1 | [React source](https://github.com/react/react/archive/61aa00df822d0eb76d0362eb8b6fdd3527693efe.tar.gz)                   |
| scheduler@0.28.0               | [React source](https://github.com/react/react/archive/1d34f91dfde6bba84d08b683aaba164c7194dacb.tar.gz)                   |
| i18next@27.2.12                | [i18next source](https://github.com/i18next/i18next/archive/96e7ba53cee455b3a0f77ba6bdbaf34b7fe9a0c8.tar.gz)             |
| react-i18next@18.0.3           | [react-i18next source](https://github.com/i18next/react-i18next/archive/def28df2de356b218131e7618d7b30b0fbae389f.tar.gz) |
| zod@4.6.7                      | [Zod source](https://github.com/colinhacks/zod/archive/b500a2ee95134f81d74da7911d7378dd2853d042.tar.gz)                  |
| chess.js@1.4.0                 | [chess.js source](https://github.com/jhlywa/chess.js/archive/ce1ff9e9fc342984ff75ca475ab39f37888cb28a.tar.gz)            |

Keep these version mappings current when dependencies change. Release operators
must keep the corresponding upstream sources accessible while distributing the
associated binaries; preserve a mirror if an upstream archive becomes unavailable.
The stockfish engine source is supplied locally as described above. This source
inventory does not claim an independent byte-for-byte rebuild of every upstream
npm package.

The [distribution policy](docs/licensing.md) describes the source offer and
release checks. Preserve all upstream notices when copying or redistributing
the corresponding components.
