import { GIFEncoder, nearestColorIndex, quantize } from 'gifenc';

// 4x4 ordered dither: fixed in place, so still areas stay identical between frames and compress away.
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((level) => (level / 15 - 0.5) * 3);
const TRANSPARENT = 255;
// Pixels this close to what is already on screen are left alone, which shrinks files a lot.
const TOLERANCE = 9;

const encoder = GIFEncoder();
const cache = new Int16Array(65536).fill(-1);
let palette;
let previous;

/** Maps pixels to the shared palette, caching by 16-bit colour because neighbours repeat a lot. */
function indexPixels(pixels, width) {
  const indexed = new Uint8Array(pixels.length / 4);
  for (let index = 0; index < indexed.length; index++) {
    if (previous) {
      const shown = palette[previous[index]];
      const start = index * 4;
      if (Math.abs(shown[0] - pixels[start]) < TOLERANCE && Math.abs(shown[1] - pixels[start + 1]) < TOLERANCE
        && Math.abs(shown[2] - pixels[start + 2]) < TOLERANCE) {
        indexed[index] = previous[index];
        continue;
      }
    }
    const nudge = BAYER[((Math.floor(index / width) & 3) << 2) | (index % width & 3)];
    const channel = (position) => Math.min(255, Math.max(0, pixels[index * 4 + position] + nudge));
    const red = channel(0);
    const green = channel(1);
    const blue = channel(2);
    const key = ((red >> 3) << 11) | ((green >> 2) << 5) | (blue >> 3);
    if (cache[key] < 0) cache[key] = nearestColorIndex(palette, [red, green, blue]);
    indexed[index] = cache[key];
  }
  return indexed;
}

/** Receives a palette sample, then frames, then a finish request; acknowledges each so the page can pace itself. */
self.onmessage = ({ data: message }) => {
  if (message.type === 'palette') {
    palette = quantize(message.pixels, TRANSPARENT, { format: 'rgb565' }).slice(0, TRANSPARENT);
    self.postMessage({ type: 'ready' });
  } else if (message.type === 'frame') {
    const { pixels, width, height, delay } = message;
    const indexed = indexPixels(pixels, width);
    const isFirst = !previous;
    const changes = isFirst ? indexed : indexed.map((color, index) => (color === previous[index] ? TRANSPARENT : color));
    const padded = isFirst ? [...palette, ...Array(256 - palette.length).fill([0, 0, 0])] : undefined;
    encoder.writeFrame(changes, width, height, {
      palette: padded, delay, repeat: 0, transparent: !isFirst, transparentIndex: TRANSPARENT, dispose: 1,
    });
    previous = indexed;
    self.postMessage({ type: 'ready' });
  } else {
    encoder.finish();
    const bytes = encoder.bytes();
    self.postMessage({ type: 'done', bytes }, [bytes.buffer]);
  }
};
