# Showcase clip

The Argus eye in a peacock's tail, written in
[Blood](https://github.com/anomalyco/blood). `eye.webp` is the part shown in the
main README. The full clip runs 11.9 seconds at 1080p and 60 frames per second.

- `showcase.blood` draws each frame as colored text cells. It uses the eye in
  [`../splash/`](../splash/).
- `render.mjs` moves the pointer and the camera, and saves each frame as a PNG.
- `sound.py` makes the sound with the Python standard library.

To rebuild it you need Blood 0.0.22, a linker that provides `wasm-ld`, Node,
Python 3 and ffmpeg. From the repository root, after `npm ci` and
`npx playwright install chromium`:

```sh
export OUT=$(mktemp -d)
mkdir "$OUT/frames" "$OUT/src"
cp assets/splash/*.blood assets/splash/package.lock assets/showcase/*.blood "$OUT/src"
sed -i.bak 's/"eyeball_frame"/"eyeball_frame", "eyeball_showcase"/' "$OUT/src/package.blood"
(cd "$OUT/src" && blood test &&
  blood build eyeball.showcase --target wasm32-unknown-unknown --emit cdylib -o "$OUT/show.wasm")
node assets/showcase/render.mjs 0 714
python3 assets/showcase/sound.py
ffmpeg -framerate 60 -i "$OUT/frames/%04d.png" -i "$OUT/sound.wav" -c:v libx264 -crf 18 \
  -pix_fmt yuv420p -c:a aac -b:a 192k -t 11.9 -movflags +faststart "$OUT/eye.mp4"
```
