# Changelog

## [0.15.2](https://github.com/getpontix/pontix/compare/@pontix/core@0.15.1...@pontix/core@0.15.2) (2026-12-24)


### Bug Fixes

* **masmovil:** recognize the sign-in tab on auth.masmovil.es ([#266](https://github.com/getpontix/pontix/issues/266)) ([471a706](https://github.com/getpontix/pontix/commit/471a706e0f0e919b6ed134385372b12a0ae248a6))

## [0.15.1](https://github.com/getpontix/pontix/compare/@pontix/core@0.15.0...@pontix/core@0.15.1) (2026-12-23)


### Bug Fixes

* **masmovil:** make Test connection check the sign-in ([#263](https://github.com/getpontix/pontix/issues/263)) ([7ad5150](https://github.com/getpontix/pontix/commit/7ad515049eaba236fb52253fe874ed3fe33d4436))

## [0.15.0](https://github.com/getpontix/pontix/compare/@pontix/core@0.14.0...@pontix/core@0.15.0) (2026-12-20)


### Features

* **core:** describe OAuth sign-in for remote MCP servers ([#240](https://github.com/getpontix/pontix/issues/240)) ([4ab10df](https://github.com/getpontix/pontix/commit/4ab10dfde5b54068d08dbe30ac7cfbefc8d83a54))
* **mcp-runtime:** connect to OAuth remote MCP servers with stored tokens ([#241](https://github.com/getpontix/pontix/issues/241)) ([407b2ff](https://github.com/getpontix/pontix/commit/407b2ff42d15a206a21b1da733fe6f6eeefe1cd1))
* **panel:** categories and search for the MCP catalog ([#234](https://github.com/getpontix/pontix/issues/234)) ([811ce66](https://github.com/getpontix/pontix/commit/811ce66543afb24f8a31b3c65d2ad092ef3a2f4a))
* **panel:** sign in to OAuth remote MCP servers ([#242](https://github.com/getpontix/pontix/issues/242)) ([504b7bb](https://github.com/getpontix/pontix/commit/504b7bb44276e5f6bf13507c8d1dacedbb0d8ba9))

## [0.14.0](https://github.com/getpontix/pontix/compare/@pontix/core@0.13.0...@pontix/core@0.14.0) (2026-12-18)


### Features

* **mcp-runtime:** connect to remote MCP servers over HTTP with header secrets ([#223](https://github.com/getpontix/pontix/issues/223)) ([dfe7407](https://github.com/getpontix/pontix/commit/dfe7407e6989b67a0894b8a986ec035ac089a209))
* **panel:** test a remote MCP server's connection from the panel ([#224](https://github.com/getpontix/pontix/issues/224)) ([eff4473](https://github.com/getpontix/pontix/commit/eff4473a4d40e7230f6c3bf1da2882cd596a307d))


### Bug Fixes

* **core:** keep a connector's headers on its own origin when following a redirect ([#221](https://github.com/getpontix/pontix/issues/221)) ([b33dad7](https://github.com/getpontix/pontix/commit/b33dad708092aebfb5cbafafca35b53dcac85fb8))

## [0.13.0](https://github.com/getpontix/pontix/compare/@pontix/core@0.12.0...@pontix/core@0.13.0) (2026-12-18)


### Features

* **core:** connectors for self-hosted services, with a server URL and browser sign-in ([#218](https://github.com/getpontix/pontix/issues/218)) ([2e86388](https://github.com/getpontix/pontix/commit/2e86388b570f59af7377de4cd747d9e29122e750))

## [0.12.0](https://github.com/getpontix/pontix/compare/@pontix/core@0.11.0...@pontix/core@0.12.0) (2026-12-16)


### Features

* **panel:** manage a connector's permissions from its page ([#213](https://github.com/getpontix/pontix/issues/213)) ([7d0fb6d](https://github.com/getpontix/pontix/commit/7d0fb6decd1419a9ecc47969e83bf8935f6dd20a))
* **runtime:** call the tools over a REST API with scoped tokens ([#216](https://github.com/getpontix/pontix/issues/216)) ([af4ce48](https://github.com/getpontix/pontix/commit/af4ce486dae336b625789b7d4aaa6a89792bf714))
* **runtime:** control tools per connector, account and tool ([#212](https://github.com/getpontix/pontix/issues/212)) ([7c740a2](https://github.com/getpontix/pontix/commit/7c740a24021b353d614d07df87d682052ae0b99b))

## [0.11.0](https://github.com/getpontix/pontix/compare/@pontix/core@0.10.0...@pontix/core@0.11.0) (2026-12-15)


### Features

* **core:** parse MCP server config in panel.json ([#177](https://github.com/getpontix/pontix/issues/177)) ([cdaac18](https://github.com/getpontix/pontix/commit/cdaac18001d60089903bd835d2dea39be7b99113))
* **mcp-runtime:** gate external write tools on per-tool owner consent ([#182](https://github.com/getpontix/pontix/issues/182)) ([39007ea](https://github.com/getpontix/pontix/commit/39007eaf23eeec67f1cfc4144876650ecf0a3784))
* **mcp-runtime:** serve external MCP server tools through the registry ([#181](https://github.com/getpontix/pontix/issues/181)) ([8d97344](https://github.com/getpontix/pontix/commit/8d97344a6fc6dfb4117272cf32060c1d4288a63e))
* **panel:** add the MCP servers API ([#184](https://github.com/getpontix/pontix/issues/184)) ([18a81dd](https://github.com/getpontix/pontix/commit/18a81dd3a8eaa91f2ea9b2dc7346148cec93b721))

## [0.10.0](https://github.com/getpontix/pontix/compare/@pontix/core@0.9.0...@pontix/core@0.10.0) (2026-12-14)


### Features

* **core:** let a connector sign browser calls with the site's own token ([#173](https://github.com/getpontix/pontix/issues/173)) ([be90713](https://github.com/getpontix/pontix/commit/be90713cc60692229a04065f4a8b761063242480))

## [0.9.0](https://github.com/getpontix/pontix/compare/@pontix/core@0.8.0...@pontix/core@0.9.0) (2026-12-12)


### Features

* **mcp-runtime:** let the owner pass a site's human check, in the browser's default context ([#152](https://github.com/getpontix/pontix/issues/152)) ([20d3d2f](https://github.com/getpontix/pontix/commit/20d3d2fa6b9ae3913e1c6e7cc1859bb93f6de8d1))
* **panel:** ask the owner to pass a connector's human check ([#153](https://github.com/getpontix/pontix/issues/153)) ([a7dd3ca](https://github.com/getpontix/pontix/commit/a7dd3cae964f778b347dc2c1917783fcae61e877))

## [0.8.0](https://github.com/getpontix/pontix/compare/@pontix/core@0.7.0...@pontix/core@0.8.0) (2026-12-11)


### Features

* **core:** let an adapter declare origins for a real browser ([#145](https://github.com/getpontix/pontix/issues/145)) ([eb75b70](https://github.com/getpontix/pontix/commit/eb75b70bac74568daa50ba17993c69e52490c7f9))
* **datadis:** electricity supplies, contract, consumption and max power from Datadis ([#143](https://github.com/getpontix/pontix/issues/143)) ([140ed67](https://github.com/getpontix/pontix/commit/140ed678f5904c79d24a8bddcc0df87ca1b2c6ae))
* **panel:** fetch a connector's icon through the real browser ([#149](https://github.com/getpontix/pontix/issues/149)) ([2802851](https://github.com/getpontix/pontix/commit/2802851d681d3c7d697d03f895d6ba7cf2a561ba))

## [0.7.0](https://github.com/getpontix/pontix/compare/@pontix/core@0.6.1...@pontix/core@0.7.0) (2026-12-10)


### Features

* **core:** a per-adapter file store, downloadable from the panel ([#107](https://github.com/getpontix/pontix/issues/107)) ([b9a921b](https://github.com/getpontix/pontix/commit/b9a921b4875aaeb4ad2234bd39f8d39b7d57339b))
* **lupa:** a read-only Club Lupa connector ([#113](https://github.com/getpontix/pontix/issues/113)) ([eba581d](https://github.com/getpontix/pontix/commit/eba581d006ba03631e8908764b62017ea5d5aea3))
* **panel:** a file area for connector downloads and owner uploads ([#112](https://github.com/getpontix/pontix/issues/112)) ([9028fa4](https://github.com/getpontix/pontix/commit/9028fa4b5122958b9911a0e4f28282c2463d9ad0))

## [0.6.1](https://github.com/getpontix/pontix/compare/@pontix/core@0.6.0...@pontix/core@0.6.1) (2026-12-09)


### Bug Fixes

* **panel:** never overwrite an unreadable panel.json, and close the consent follow-ups ([#99](https://github.com/getpontix/pontix/issues/99)) ([4633aa4](https://github.com/getpontix/pontix/commit/4633aa447cad490a96d1714eafffc431c07bc03c))

## [0.6.0](https://github.com/getpontix/pontix/compare/@pontix/core@0.5.0...@pontix/core@0.6.0) (2026-12-09)


### Features

* **cli:** sign in to Google Calendar from the terminal ([#97](https://github.com/getpontix/pontix/issues/97)) ([2ffc736](https://github.com/getpontix/pontix/commit/2ffc73657a633fd74811aafa484dfaad0f6bf9db))

## [0.5.0](https://github.com/getpontix/pontix/compare/@pontix/core@0.4.0...@pontix/core@0.5.0) (2026-12-06)


### Features

* **infojobs:** add the InfoJobs connector with offer search and detail ([#42](https://github.com/getpontix/pontix/issues/42)) ([074ec3e](https://github.com/getpontix/pontix/commit/074ec3e4748c29787e0052128ef114f691729435))
