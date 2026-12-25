# Init splash

The eye that `argus-reviewer init` plays, written in
[Blood](https://github.com/anomalyco/blood). It is the
same eye as the logo in `assets/brand/`, with far more detail. That detail stays out of
icons, comments, reports and the dashboard (see `DESIGN.md` 0.1).

`src/ui/splash-wasm.generated.ts` holds this code compiled to WebAssembly. The
module has no imports, so it can only compute. It returns what to write: the cells
that changed, in 24-bit or 256 colours. `src/ui/splash.ts` owns input, timing and
terminal state.

After an edit, rebuild with Blood 0.0.22 and a linker that provides `wasm-ld`. From the
repository root:

```sh
rm -f /tmp/eyeball.wasm
(cd assets/splash && blood check && blood test &&
  blood build eyeball.frame --target wasm32-unknown-unknown --emit cdylib -o /tmp/eyeball.wasm) &&
  node scripts/build-splash.mjs /tmp/eyeball.wasm &&
  npm run build
```

A unit test fails if a `.blood` file changes without this rebuild.

To preview the art natively, run `blood run` in this directory. That preview
wakes the eyes on a timer. In `init` they wake only for checks that passed.

`NOTICE` covers the Blood runtime code that is compiled into the module.
