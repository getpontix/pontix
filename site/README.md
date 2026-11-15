# Pontix landing page

A static site with no build step and no network requests. Every file here is
served as-is.

## Preview locally

```sh
python3 -m http.server --directory site 8080
# → http://127.0.0.1:8080
```

Opening `index.html` straight from disk also works, but a server matches how it
will be deployed.

## The logo

`logo.svg` is a copy of the mark drawn in `packages/panel/src/brand.ts`. A test
in `packages/panel/src/page.test.ts` fails if the two differ, so change the
source and copy it here, never the other way round.
