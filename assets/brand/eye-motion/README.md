# Eye motion

The full Argus mark's idle glance and blink, authored in
[Blood](https://github.com/anomalyco/blood). The generated CSS lives in
`motion.css` and is committed, so the normal brand build and CI do not need
Blood. `scripts/build-eye-motion.mjs` inlines it only into `mark.svg` exports
(full mark, light and dark); optical small marks, app icons and the favicon
stay still.

From the repository root, with Blood 0.0.20 installed at `~/.blood/bin/blood`
or `BLOOD_BIN` set:

```sh
npm run motion:eye
npm run brand
```

`npm run motion:eye` runs `blood test`, then writes `motion.css` with a
SHA-256 over every `.blood` source file. `tests/unit/brand-assets.test.ts`
recomputes that hash, so editing Blood without regenerating CSS fails CI.

The generated CSS is self-contained. It uses CSS transforms and `@keyframes` only,
has no JavaScript or external assets, and disables both animations under
`prefers-reduced-motion: reduce`. Blood is an authoring tool here; no Blood
runtime code is compiled into Argus.
