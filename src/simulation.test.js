import assert from 'node:assert/strict';
import test from 'node:test';
import { createAverager, FIELDS, GREEN, OFFSET_X, OFFSET_Z, RED, Simulation, SQUASH } from './simulation.js';

/** Builds a picture whose left half is red and right half is green, so averages are easy to predict. */
function makePicture(width, height) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index++) {
    data[index * 4 + (index % width < width / 2 ? 0 : 1)] = 255;
    data[index * 4 + 3] = 255;
  }
  return { data, width, height };
}

for (const aspect of [2, 1, 0.5, 1.37]) {
  test(`cuts resolve into the picture at aspect ${aspect}`, () => {
    const simulation = new Simulation({ average: createAverager(makePicture(128, 128)), aspect, detail: 64, seconds: 8 });
    assert.ok(Math.abs(simulation.pieces[RED] - 0.5) < 1e-6, 'slab starts as the average colour');
    simulation.advanceTo(8);
    const { columns, rows } = simulation.plan;
    assert.equal(Math.max(columns, rows), 64);
    assert.equal(simulation.pieces.length, columns * rows * FIELDS);
    for (let index = 0; index < columns * rows; index++) {
      const piece = simulation.pieces.subarray(index * FIELDS);
      const isLeft = index % columns < columns / 2;
      assert.ok(Math.abs(piece[RED] - (isLeft ? 1 : 0)) < 0.01);
      assert.ok(Math.abs(piece[GREEN] - (isLeft ? 0 : 1)) < 0.01);
      for (const field of [OFFSET_X, OFFSET_Z, SQUASH]) assert.ok(Math.abs(piece[field]) < 0.004, 'piece settled');
    }
  });
}

test('playback is the same at any frame rate and after a reset', () => {
  const simulation = new Simulation({ average: createAverager(makePicture(64, 64)), aspect: 1, detail: 32, seconds: 6 });
  simulation.advanceTo(4);
  const once = simulation.pieces.slice();
  simulation.reset();
  for (let time = 0; time <= 4; time += 0.05) simulation.advanceTo(time);
  simulation.advanceTo(4);
  assert.deepEqual(simulation.pieces, once);
});
