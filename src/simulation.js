/** Slab thickness in world units; the slab's long side is always SLAB_LENGTH. */
export const SLAB_THICKNESS = 0.7;
export const SLAB_LENGTH = 6;
export const STEP = 1 / 240;

// Pacing measured from the chop sounds in the original clip.
const FIRST_CHOP = 1.66;
const KNIFE_ENTRY = 0.75;
// Seconds between the last chop of one round and the first chop of the next.
const ROUND_GAPS = [1.05, 0.94, 0.84, 0.73, 0.71, 0.61, 0.57, 0.5, 0.5, 0.44, 0.41, 0.38, 0.36];
// Seconds between chops: a [first, second] round for each cut count 1, 2, 4 ... 64.
const CHOP_INTERVALS = [[0.6, 0.6], [0.54, 0.49], [0.367, 0.34], [0.227, 0.214], [0.142, 0.134], [0.072, 0.067], [0.0365, 0.034]];
/** Share of a chop's interval that passes before the blade lands. */
const IMPACT_PHASE = 0.35;
const FINAL_HOLD = 3;
const BLADE_HALF_THICKNESS = 0.05;
const HEEL_CLEARANCE = 0.35;

// Per-piece state layout inside the flat Float32Array.
export const FIELDS = 17;
export const [OFFSET_X, OFFSET_Z, VELOCITY_X, VELOCITY_Z, LEAN_X, LEAN_Z, LEAN_VELOCITY_X, LEAN_VELOCITY_Z,
  SQUASH, SQUASH_VELOCITY, RADIUS, RED, GREEN, BLUE, TARGET_RED, TARGET_GREEN, TARGET_BLUE] = Array(FIELDS).keys();

// Feel knobs. Contact stiffness must stay below 1 / (4 * STEP^2) or the solver blows up.
const CONTACT_STIFFNESS = 9000;
const HOME_STIFFNESS = 170;
const HOME_DAMPING = 13;
const COLOR_RATE = 13;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const mix = (from, to, amount) => from + (to - from) * amount;
const smooth = (amount) => amount * amount * (3 - 2 * amount);

/**
 * Lets any rectangle of the picture be averaged in constant time, since every cut needs new averages.
 * Builds a summed-area table from sRGB pixels and returns an averager that yields linear-light colour.
 */
export function createAverager({ data, width, height }) {
  const stride = width + 1;
  const sums = new Float64Array(stride * (height + 1) * 3);
  const toLinear = Float64Array.from({ length: 256 }, (_, level) => {
    const channel = level / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let channel = 0; channel < 3; channel++) {
        const here = ((y + 1) * stride + x + 1) * 3 + channel;
        sums[here] = toLinear[data[(y * width + x) * 4 + channel]]
          + sums[here - 3] + sums[here - stride * 3] - sums[here - stride * 3 - 3];
      }
    }
  }
  return (left, top, right, bottom) => {
    const x0 = clamp(Math.round(left * width), 0, width - 1);
    const y0 = clamp(Math.round(top * height), 0, height - 1);
    const x1 = clamp(Math.round(right * width), x0 + 1, width);
    const y1 = clamp(Math.round(bottom * height), y0 + 1, height);
    const area = (x1 - x0) * (y1 - y0);
    return [0, 1, 2].map((channel) => (
      sums[(y1 * stride + x1) * 3 + channel] - sums[(y0 * stride + x1) * 3 + channel]
      - sums[(y1 * stride + x0) * 3 + channel] + sums[(y0 * stride + x0) * 3 + channel]) / area);
  };
}

/**
 * Decides the whole choreography up front so playback and export are identical.
 * Halves the longer side of the pieces each round until the long side holds `detail` pieces, at the original clip's pace.
 */
export function planCuts(width, depth, detail) {
  const stages = [];
  const count = { x: 1, z: 1 };
  let previousAxis = 'z';
  let nextChop = FIRST_CHOP;
  for (;;) {
    const difference = width / count.x - depth / count.z;
    const axis = Math.abs(difference) < 1e-6 ? (previousAxis === 'x' ? 'z' : 'x') : difference > 0 ? 'x' : 'z';
    const cuts = count[axis];
    // Stop at the full count once pieces are nearly square; another cut would only make them slivers.
    const ratio = (width / count.x) / (depth / count.z);
    const isFinished = Math.max(count.x, count.z) === detail && Math.max(ratio, 1 / ratio) < Math.SQRT2;
    if (isFinished || cuts * 2 > detail) break;
    const isSecondRound = stages.some((stage) => stage.cuts === cuts);
    const period = CHOP_INTERVALS[Math.log2(cuts)][Number(isSecondRound)];
    const chopStart = nextChop - IMPACT_PHASE * period;
    const start = stages.at(-1)?.end ?? KNIFE_ENTRY;
    stages.push({ axis, cuts, period, firstChop: nextChop, start, travel: chopStart - start, end: chopStart + cuts * period });
    nextChop += (cuts - 1) * period + ROUND_GAPS[stages.length - 1];
    count[axis] *= 2;
    previousAxis = axis;
  }
  const cutsEnd = stages.at(-1).end;
  return { stages, columns: count.x, rows: count.z, cutsEnd, seconds: cutsEnd + FINAL_HOLD };
}

/**
 * The clay slab and knife: owns every piece's motion and applies the cuts on schedule.
 * Each piece is a reduced soft body (slide, lean and squash springs) that collides with its grid neighbours.
 */
export class Simulation {
  /** Prepares a run for one picture; its length follows from the number of cuts. */
  constructor({ average, aspect, detail }) {
    this.average = average;
    this.width = aspect >= 1 ? SLAB_LENGTH : SLAB_LENGTH * aspect;
    this.depth = aspect >= 1 ? SLAB_LENGTH / aspect : SLAB_LENGTH;
    this.plan = planCuts(this.width, this.depth, detail);
    this.seconds = this.plan.seconds;
    this.reset();
  }

  /** Rewinds to the single uncut slab so the same run can be replayed exactly. */
  reset() {
    this.stepIndex = 0;
    this.stageIndex = 0;
    this.cutIndex = 0;
    this.columnEdges = [0, 1];
    this.rowEdges = [0, 1];
    this.pieces = new Float32Array(FIELDS);
    const color = this.average(0, 0, 1, 1);
    this.pieces.set([...color, ...color], RED);
    this.pieces[RADIUS] = this.radiusFor(this.width, this.depth);
    this.updateKnife(0);
  }

  get time() { return this.stepIndex * STEP; }

  /** Keeps corner rounding soft on big pieces yet proportional on tiny ones. */
  radiusFor(width, depth) { return Math.min(0.17, 0.27 * Math.min(width, depth)); }

  /** Runs fixed steps up to a moment in time, which keeps results independent of frame rate. */
  advanceTo(time) {
    const target = Math.round(Math.min(time, this.seconds) / STEP);
    while (this.stepIndex < target) this.step();
  }

  /** Gives the position of a stage's nth cut, as a 0..1 fraction; rows are cut front to back. */
  cutFraction(stage, cut) {
    const fraction = (cut + 0.5) / stage.cuts;
    return stage.axis === 'x' ? fraction : 1 - fraction;
  }

  /** Places the knife over a cut line, handle toward the viewer for columns and to the right for rows. */
  poseFor(axis, fraction, height) {
    return axis === 'x'
      ? { x: (fraction - 0.5) * this.width, y: height, z: this.depth / 2 + HEEL_CLEARANCE, angle: -Math.PI / 2 }
      : { x: this.width / 2 + HEEL_CLEARANCE, y: height, z: (fraction - 0.5) * this.depth, angle: 0 };
  }

  /** Moves the knife along its choreography and reports which cut, if any, is pressing into the clay. */
  updateKnife(time) {
    const { stages, cutsEnd } = this.plan;
    const parked = { x: this.width / 2 + 7.5, y: 2.2, z: this.depth / 2 + 4, angle: -Math.PI / 4 };
    const hover = (stage) => SLAB_THICKNESS + clamp(stage.period * 2.2, 0.12, 0.8);
    const lastPose = (stage) => this.poseFor(stage.axis, this.cutFraction(stage, stage.cuts - 1), hover(stage));
    const travel = (from, to, amount, arc) => {
      const eased = smooth(clamp(amount, 0, 1));
      const pose = {};
      for (const key of ['x', 'y', 'z', 'angle']) pose[key] = mix(from[key], to[key], eased);
      pose.y += Math.sin(eased * Math.PI) * arc;
      return pose;
    };
    this.pressing = null;
    if (time >= cutsEnd) {
      this.knife = travel(lastPose(stages.at(-1)), parked, (time - cutsEnd) / 0.7, 0.3);
      return;
    }
    const index = Math.max(0, stages.findLastIndex((stage) => time >= stage.start));
    const stage = stages[index];
    const elapsed = time - stage.start;
    if (elapsed < stage.travel) {
      const from = index === 0 ? parked : lastPose(stages[index - 1]);
      const to = this.poseFor(stage.axis, this.cutFraction(stage, 0), hover(stage));
      this.knife = travel(from, to, elapsed / stage.travel, 0.35);
      return;
    }
    const progress = (elapsed - stage.travel) / stage.period;
    const cut = Math.min(stage.cuts - 1, Math.floor(progress));
    const phase = progress - cut;
    const down = phase < IMPACT_PHASE ? (phase / IMPACT_PHASE) ** 2 : phase < 0.52 ? 1 : 1 - smooth(clamp((phase - 0.52) / 0.48, 0, 1));
    const next = Math.min(cut + 1, stage.cuts - 1);
    const slide = smooth(clamp((phase - 0.62) / 0.38, 0, 1));
    const fraction = mix(this.cutFraction(stage, cut), this.cutFraction(stage, next), slide);
    this.knife = this.poseFor(stage.axis, fraction, mix(hover(stage), 0.03, down));
    const penetration = SLAB_THICKNESS - this.knife.y;
    if (penetration > 0) {
      const index0 = stage.axis === 'x' ? cut * 2 : stage.cuts - 1 - cut;
      this.pressing = { axis: stage.axis, index: index0, penetration, isSplit: false, rising: phase > 0.52 };
    }
  }

  /** Performs every cut that is due by now; several can fall in one step near the end. */
  applyDueCuts(time) {
    const { stages } = this.plan;
    while (this.stageIndex < stages.length) {
      const stage = stages[this.stageIndex];
      const due = stage.firstChop + this.cutIndex * stage.period;
      if (time < due) return;
      this.split(stage.axis, stage.axis === 'x' ? this.cutIndex * 2 : stage.cuts - 1 - this.cutIndex);
      if (++this.cutIndex === stage.cuts) {
        this.cutIndex = 0;
        this.stageIndex++;
      }
    }
  }

  /** Halves one whole column or row; the halves inherit motion and fade toward their own average colour. */
  split(axis, index) {
    const edges = axis === 'x' ? this.columnEdges : this.rowEdges;
    const oldColumns = this.columnEdges.length - 1;
    edges.splice(index + 1, 0, (edges[index] + edges[index + 1]) / 2);
    const columns = this.columnEdges.length - 1;
    const rows = this.rowEdges.length - 1;
    const next = new Float32Array(columns * rows * FIELDS);
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        const line = axis === 'x' ? column : row;
        const oldColumn = axis === 'x' && column > index ? column - 1 : column;
        const oldRow = axis === 'z' && row > index ? row - 1 : row;
        const source = (oldRow * oldColumns + oldColumn) * FIELDS;
        const target = (row * columns + column) * FIELDS;
        next.set(this.pieces.subarray(source, source + FIELDS), target);
        if (line !== index && line !== index + 1) continue;
        const side = line === index ? -1 : 1;
        const size = (edges[line + 1] - edges[line]) * (axis === 'x' ? this.width : this.depth);
        const kick = side * Math.min(1, size) * (0.8 + 0.4 * Math.abs(Math.sin(row * 12.9 + column * 78.2)));
        next[target + (axis === 'x' ? LEAN_VELOCITY_X : LEAN_VELOCITY_Z)] += kick * 2.6;
        next[target + SQUASH_VELOCITY] += Math.min(1, size) * 2.2;
        next.set(this.average(this.columnEdges[column], this.rowEdges[row],
          this.columnEdges[column + 1], this.rowEdges[row + 1]), target + TARGET_RED);
      }
    }
    this.pieces = next;
  }

  /** Advances the physics by one fixed step: blade wedge, neighbour contact, then the piece springs. */
  step() {
    const time = ++this.stepIndex * STEP;
    this.updateKnife(time);
    this.applyDueCuts(time);
    const { pieces, pressing, columnEdges, rowEdges } = this;
    const columns = columnEdges.length - 1;
    const rows = rowEdges.length - 1;
    const colorBlend = 1 - Math.exp(-COLOR_RATE * STEP);
    const activeStage = this.plan.stages[this.stageIndex];
    if (pressing) {
      // The scheduled cut has happened once the counter moved past it.
      const lines = (pressing.axis === 'x' ? columns : rows);
      const pending = activeStage && activeStage.axis === pressing.axis
        && pressing.index === (pressing.axis === 'x' ? this.cutIndex * 2 : activeStage.cuts - 1 - this.cutIndex);
      pressing.isSplit = !pending && pressing.index + 1 < lines;
    }

    // Contact: overlapping neighbours push each other apart (rest gap is zero).
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        const here = (row * columns + column) * FIELDS;
        if (column + 1 < columns) {
          const overlap = pieces[here + OFFSET_X] - pieces[here + FIELDS + OFFSET_X];
          if (overlap > 0) {
            pieces[here + VELOCITY_X] -= overlap * CONTACT_STIFFNESS * STEP;
            pieces[here + FIELDS + VELOCITY_X] += overlap * CONTACT_STIFFNESS * STEP;
          }
        }
        if (row + 1 < rows) {
          const below = here + columns * FIELDS;
          const overlap = pieces[here + OFFSET_Z] - pieces[below + OFFSET_Z];
          if (overlap > 0) {
            pieces[here + VELOCITY_Z] -= overlap * CONTACT_STIFFNESS * STEP;
            pieces[below + VELOCITY_Z] += overlap * CONTACT_STIFFNESS * STEP;
          }
        }
      }
    }

    for (let row = 0; row < rows; row++) {
      const pieceDepth = (rowEdges[row + 1] - rowEdges[row]) * this.depth;
      for (let column = 0; column < columns; column++) {
        const here = (row * columns + column) * FIELDS;
        const pieceWidth = (columnEdges[column + 1] - columnEdges[column]) * this.width;
        const size = Math.min(1, pieceWidth, pieceDepth);
        const wobbleStiffness = 420 / (0.35 + size);
        let squashTarget = 0;
        const line = pressing && (pressing.axis === 'x' ? column : row);

        for (let axis = 0; axis < 2; axis++) {
          const offset = here + OFFSET_X + axis;
          const velocity = here + VELOCITY_X + axis;
          const lean = here + LEAN_X + axis;
          const leanVelocity = here + LEAN_VELOCITY_X + axis;
          const before = pieces[velocity];
          pieces[velocity] -= (pieces[offset] * HOME_STIFFNESS + pieces[velocity] * HOME_DAMPING) * STEP;
          pieces[offset] += pieces[velocity] * STEP;

          if (pressing?.isSplit && axis === (pressing.axis === 'x' ? 0 : 1)
            && (line === pressing.index || line === pressing.index + 1)) {
            const side = line === pressing.index ? -1 : 1;
            const wedge = Math.min(BLADE_HALF_THICKNESS, pressing.penetration * 0.3, (axis ? pieceDepth : pieceWidth) * 0.4);
            if (pieces[offset] * side < wedge) {
              pieces[offset] = side * wedge;
              pieces[velocity] = 0;
            }
          }
          // Inertia: the top lags behind whatever the base just did.
          pieces[leanVelocity] -= clamp(pieces[velocity] - before, -0.4, 0.4) * 0.5
            + (pieces[lean] * wobbleStiffness + pieces[leanVelocity] * 9) * STEP;
          pieces[lean] = clamp(pieces[lean] + pieces[leanVelocity] * STEP, -0.25 * size, 0.25 * size);
        }

        if (pressing && !pressing.isSplit && line === pressing.index) {
          squashTarget = -0.35 * Math.min(pressing.penetration, 0.4);
        }
        pieces[here + SQUASH_VELOCITY] += ((squashTarget - pieces[here + SQUASH]) * wobbleStiffness * 1.6
          - pieces[here + SQUASH_VELOCITY] * 11) * STEP;
        pieces[here + SQUASH] = clamp(pieces[here + SQUASH] + pieces[here + SQUASH_VELOCITY] * STEP, -0.25, 0.25);

        pieces[here + RADIUS] += (this.radiusFor(pieceWidth, pieceDepth) - pieces[here + RADIUS]) * colorBlend * 3;
        for (let channel = 0; channel < 3; channel++) {
          pieces[here + RED + channel] += (pieces[here + TARGET_RED + channel] - pieces[here + RED + channel]) * colorBlend;
        }
      }
    }
  }
}
