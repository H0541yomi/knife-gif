# Chop Chop

Give it an image. A knife chops a plain slab of clay until your picture appears, then you download the GIF.
Everything runs in the browser; images are never uploaded.

Inspired by [this clip](https://x.com/rexie_ll/status/2136498570878718077).

## How it works

- `src/simulation.js`: plans the cuts, with chop timing measured from the original clip, and runs the physics at a fixed 240 steps per second. Pieces slide, lean and squash on springs, collide with their neighbours, and get wedged apart by the blade. Each piece takes the average colour of its part of the image.
- `src/scene.js`: draws the clay, knife and board with Three.js. All pieces share one instanced draw call.
- `src/gif.worker.js`: encodes the GIF in a worker, storing only the pixels that change between frames.
- `src/main.js`: page controls, preview and export.

## Run it

```sh
pnpm install
pnpm dev
pnpm test
```
