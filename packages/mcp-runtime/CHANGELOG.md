# Changelog

## [0.14.0](https://github.com/getpontix/pontix/compare/@pontix/mcp-runtime@0.13.0...@pontix/mcp-runtime@0.14.0) (2026-12-14)


### Features

* **core:** let a connector sign browser calls with the site's own token ([#173](https://github.com/getpontix/pontix/issues/173)) ([be90713](https://github.com/getpontix/pontix/commit/be90713cc60692229a04065f4a8b761063242480))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @pontix/core bumped to 0.10.0

## [0.13.0](https://github.com/getpontix/pontix/compare/@pontix/mcp-runtime@0.12.0...@pontix/mcp-runtime@0.13.0) (2026-12-12)


### Features

* **mcp-runtime:** let the owner pass a site's human check, in the browser's default context ([#152](https://github.com/getpontix/pontix/issues/152)) ([20d3d2f](https://github.com/getpontix/pontix/commit/20d3d2fa6b9ae3913e1c6e7cc1859bb93f6de8d1))
* **panel:** ask the owner to pass a connector's human check ([#153](https://github.com/getpontix/pontix/issues/153)) ([a7dd3ca](https://github.com/getpontix/pontix/commit/a7dd3cae964f778b347dc2c1917783fcae61e877))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @pontix/core bumped to 0.9.0

## [0.12.0](https://github.com/getpontix/pontix/compare/@pontix/mcp-runtime@0.11.0...@pontix/mcp-runtime@0.12.0) (2026-12-11)


### Features

* **mcp-runtime:** run an adapter's calls in a real browser page ([#146](https://github.com/getpontix/pontix/issues/146)) ([92b55cf](https://github.com/getpontix/pontix/commit/92b55cf4fa2d44a6bb0f161f3d23d0b3b7af8134))
* **panel:** fetch a connector's icon through the real browser ([#149](https://github.com/getpontix/pontix/issues/149)) ([2802851](https://github.com/getpontix/pontix/commit/2802851d681d3c7d697d03f895d6ba7cf2a561ba))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @pontix/core bumped to 0.8.0

## [0.11.0](https://github.com/getpontix/pontix/compare/@pontix/mcp-runtime@0.10.0...@pontix/mcp-runtime@0.11.0) (2026-12-10)


### ⚠ BREAKING CHANGES

* **docker:** ship the engine only; every connector comes from npm ([#129](https://github.com/getpontix/pontix/issues/129))
* **docker:** a deployment whose panel.json never recorded an enabled choice used to serve everything the image baked in; it now comes back with no connectors and they must be installed from the panel. One with a recorded choice reinstalls its connectors at start.

### Features

* **docker:** ship the engine only; every connector comes from npm ([#129](https://github.com/getpontix/pontix/issues/129)) ([8e3cd9b](https://github.com/getpontix/pontix/commit/8e3cd9b0cb2e7d973d1726f37be2ad19ea9e8f77))


### Tests

* **docker:** the e2e installs renfe from npm into the empty image, enables it, ([8e3cd9b](https://github.com/getpontix/pontix/commit/8e3cd9b0cb2e7d973d1726f37be2ad19ea9e8f77))

## [0.10.0](https://github.com/getpontix/pontix/compare/@pontix/mcp-runtime@0.9.0...@pontix/mcp-runtime@0.10.0) (2026-12-10)


### Features

* **panel:** install new connectors in Docker without a new image ([#120](https://github.com/getpontix/pontix/issues/120)) ([928f84a](https://github.com/getpontix/pontix/commit/928f84aaff7ea550de8e30c2df2d5bdd180d3c1e))

## [0.9.0](https://github.com/getpontix/pontix/compare/@pontix/mcp-runtime@0.8.3...@pontix/mcp-runtime@0.9.0) (2026-12-10)


### Features

* **core:** a per-adapter file store, downloadable from the panel ([#107](https://github.com/getpontix/pontix/issues/107)) ([b9a921b](https://github.com/getpontix/pontix/commit/b9a921b4875aaeb4ad2234bd39f8d39b7d57339b))
* **panel:** a file area for connector downloads and owner uploads ([#112](https://github.com/getpontix/pontix/issues/112)) ([9028fa4](https://github.com/getpontix/pontix/commit/9028fa4b5122958b9911a0e4f28282c2463d9ad0))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @pontix/core bumped to 0.7.0

## [0.8.3](https://github.com/getpontix/pontix/compare/@pontix/mcp-runtime@0.8.2...@pontix/mcp-runtime@0.8.3) (2026-12-09)


### Bug Fixes

* **mcp-runtime:** apply consent revokes before restarting a module that was down ([#102](https://github.com/getpontix/pontix/issues/102)) ([000d878](https://github.com/getpontix/pontix/commit/000d87840a87364c7f5f437d7dd821b8545690e8))

## [0.8.2](https://github.com/getpontix/pontix/compare/@pontix/mcp-runtime@0.8.1...@pontix/mcp-runtime@0.8.2) (2026-12-09)


### Bug Fixes

* **panel:** never overwrite an unreadable panel.json, and close the consent follow-ups ([#99](https://github.com/getpontix/pontix/issues/99)) ([4633aa4](https://github.com/getpontix/pontix/commit/4633aa447cad490a96d1714eafffc431c07bc03c))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @pontix/core bumped to 0.6.1

## [0.8.1](https://github.com/getpontix/pontix/compare/@pontix/mcp-runtime@0.8.0...@pontix/mcp-runtime@0.8.1) (2026-12-09)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @pontix/core bumped to 0.6.0

## [0.8.0](https://github.com/getpontix/pontix/compare/@pontix/mcp-runtime@0.7.0...@pontix/mcp-runtime@0.8.0) (2026-12-08)


### Features

* **runtime:** swap a module's adapter live when the module layer changes ([#78](https://github.com/getpontix/pontix/issues/78)) ([ce77573](https://github.com/getpontix/pontix/commit/ce775731b333ff823219d0c4a5bb4f1a8e427797))

## [0.7.0](https://github.com/getpontix/pontix/compare/@pontix/mcp-runtime@0.6.2...@pontix/mcp-runtime@0.7.0) (2026-12-07)


### Features

* **runtime:** serve third-party data tools the operator allowed per tool ([#65](https://github.com/getpontix/pontix/issues/65)) ([a3df5bd](https://github.com/getpontix/pontix/commit/a3df5bde105898c687e377c5e1705fb4e83f785b))
* **runtime:** serve third-party data tools the operator consented to in panel.json ([a3df5bd](https://github.com/getpontix/pontix/commit/a3df5bde105898c687e377c5e1705fb4e83f785b))

## [0.6.2](https://github.com/getpontix/pontix/compare/@pontix/mcp-runtime@0.6.1...@pontix/mcp-runtime@0.6.2) (2026-12-07)


### Bug Fixes

* **cli:** make the npm install path work from a fresh install ([#60](https://github.com/getpontix/pontix/issues/60)) ([f8f5548](https://github.com/getpontix/pontix/commit/f8f55488861346669df4968056f0f44c2f14925a))

## [0.6.1](https://github.com/getpontix/pontix/compare/@pontix/mcp-runtime@0.6.0...@pontix/mcp-runtime@0.6.1) (2026-12-06)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @pontix/core bumped to 0.5.0
