# Demo photos

Draws the demo club's sample photos in `server/src/assets/demo-photos` (see the [CREDITS](../../server/src/assets/demo-photos/CREDITS.md) there). Not part of the app or its build: run it only to change the pictures.

`page/scene.js` builds each picture with [three.js](https://threejs.org) in a headless Chromium: made-up cars in four body styles (roadster, coupe, hatch, sedan) on an asphalt car park with cones, trees and light poles, and event scenes. There are no people and no number plates, so the pictures can be shown anywhere. Everything is seeded and drawn with software WebGL, so a run draws the same pictures again.

```sh
npm install --prefix tools/demo-photos      # once: three.js, in this folder only
node tools/demo-photos/make.mjs             # all 54 pictures, two copies each
node tools/demo-photos/make.mjs --only car-coupe-red --out /tmp/try
```

It uses the repository's Playwright; set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to an installed Chromium if Playwright's own isn't downloaded.

The list of pictures (names, the car in each) must match `DEMO_EVENT_PHOTOS` and `DEMO_CAR_STYLES` in `server/src/domain/demoPhotos.js`; `server/test/services/demoPhotos.test.js` checks that every picture the demo uses is there, within RM's size limits, and that none is left over. Keep the files small: they ship inside every download (about 4.6 MB for all of them today).
