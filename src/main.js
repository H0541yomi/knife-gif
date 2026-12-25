import '@fontsource/bagel-fat-one/latin-400.css';
import './style.css';
import sampleUrl from './sample.svg?url';
import { ClayScene } from './scene.js';
import { createAverager, Simulation } from './simulation.js';

// GIF timing works in hundredths of a second, so this is exactly 6 per frame.
const FRAMES_PER_SECOND = 100 / 6;
const MAX_SAMPLE_SIZE = 768;
const MAX_ASPECT = 2.6;

const element = (id) => document.getElementById(id);
const form = element('controls');
const stage = element('stage');
const stageContext = stage.getContext('2d');
const statusText = element('status');
const makeButton = element('make');

let clayScene;
let picture;
let simulation;
let fileName = 'sample';
let startedAt = 0;
let isPlaying = !matchMedia('(prefers-reduced-motion: reduce)').matches;
let isExporting = false;
let resultUrl;
let loadCount = 0;

/** Shows a short message to the user; errors get announced and coloured. */
function report(message, isError = false) {
  statusText.textContent = message;
  statusText.classList.toggle('error', isError);
}

/** Reads any browser-supported picture into capped-size pixels, centre-cropping extreme shapes. */
async function readPicture(url) {
  const image = new Image();
  image.src = url;
  await image.decode();
  const { naturalWidth: fullWidth, naturalHeight: fullHeight } = image;
  const width = Math.min(fullWidth, fullHeight * MAX_ASPECT);
  const height = Math.min(fullHeight, fullWidth * MAX_ASPECT);
  const scale = Math.min(1, MAX_SAMPLE_SIZE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, (fullWidth - width) / 2, (fullHeight - height) / 2, width, height, 0, 0, canvas.width, canvas.height);
  const average = createAverager(context.getImageData(0, 0, canvas.width, canvas.height));
  return { average, aspect: width / height, accent: pickAccent(average) };
}

/** Finds the picture's most vivid area; the knife handle and tablecloth both use it. */
function pickAccent(average) {
  let best = [0.03, 0.4, 0.17];
  let bestVividness = 0.12;
  for (let index = 0; index < 256; index++) {
    const x = index % 16;
    const y = index >> 4;
    const color = average(x / 16, y / 16, (x + 1) / 16, (y + 1) / 16);
    const vividness = Math.max(...color) - Math.min(...color);
    if (vividness > bestVividness) {
      bestVividness = vividness;
      best = color;
    }
  }
  return best;
}

/** Gives an element a clay colour, livened up from a muddy average, with ink that stays readable on it. */
function paintClay(target, color) {
  const mean = (color[0] + color[1] + color[2]) / 3;
  const lively = color.map((channel) => Math.min(0.92, Math.max(0.03, mean + (channel - mean) * 1.45)));
  const luminance = lively[0] * 0.2126 + lively[1] * 0.7152 + lively[2] * 0.0722;
  target.style.setProperty('--clay', `color(srgb-linear ${lively.join(' ')})`);
  target.style.setProperty('--ink', luminance > 0.2 ? '#2b1710' : '#fff8ec');
}

/** Dresses the whole page in the picture's colours, so the interface is itself cut from the picture. */
function paintPage({ average, aspect, accent }) {
  const root = document.documentElement;
  paintClay(root, accent);
  root.style.setProperty('--accent', root.style.getPropertyValue('--clay'));
  const cell = (index) => {
    const x = index % 4;
    const y = index >> 2;
    return average(x / 4, y / 2, (x + 1) / 4, (y + 1) / 2);
  };
  document.querySelectorAll('.tile').forEach((tile, index) => {
    paintClay(tile, cell(index));
    tile.getAnimations().forEach((animation) => animation.cancel());
    if (isPlaying) {
      tile.animate([{ transform: 'scale(1.12, 0.8)' }, { transform: 'scale(0.95, 1.07)', offset: 0.45 }, { transform: 'none' }],
        { duration: 420, delay: index * 35, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' });
    }
  });
  makeButton.querySelectorAll('.slice').forEach((slice, index) => paintClay(slice, cell(index)));
  // The main button takes the picture colour that stands out most from the cloth.
  const distance = (color) => color.reduce((sum, channel, index) => sum + Math.abs(channel - accent[index]), 0);
  const standout = Array.from({ length: 1024 }, (_, index) => {
    const x = index % 32;
    const y = index >> 5;
    return average(x / 32, y / 32, (x + 1) / 32, (y + 1) / 32);
  }).reduce((best, color) => {
    const score = (candidate) => distance(candidate) * (0.05 + Math.max(...candidate) - Math.min(...candidate));
    return score(color) > score(best) ? color : best;
  });
  paintClay(makeButton, standout);
  paintClay(element('download'), standout);

  document.querySelectorAll('.swatch').forEach((swatch) => {
    const columns = Number(swatch.dataset.columns);
    const rows = Math.max(1, Math.round(columns / Math.min(1.8, Math.max(0.8, aspect))));
    swatch.width = columns;
    swatch.height = rows;
    const context = swatch.getContext('2d');
    for (let index = 0; index < columns * rows; index++) {
      const x = index % columns;
      const y = Math.floor(index / columns);
      const color = average(x / columns, y / rows, (x + 1) / columns, (y + 1) / rows);
      context.fillStyle = `color(srgb-linear ${color.join(' ')})`;
      context.fillRect(x, y, 1, 1);
    }
  });
}

/** Rebuilds the run from the current picture and settings, then starts it from the uncut slab. */
function restart() {
  if (!picture || isExporting) return;
  simulation = new Simulation({ ...picture, detail: Number(form.elements.detail.value) });
  clayScene.prepare(simulation, picture.accent.map((channel) => channel * 0.6));
  stage.width = clayScene.canvas.width;
  stage.height = clayScene.canvas.height;
  stage.style.aspectRatio = `${stage.width} / ${stage.height}`;
  startedAt = performance.now();
  draw(stageContext, 0);
}

/** Draws one moment into any 2D canvas; preview and export both use it. */
function draw(context, time) {
  simulation.advanceTo(time);
  clayScene.render(simulation);
  context.imageSmoothingQuality = 'high';
  context.drawImage(clayScene.canvas, 0, 0, context.canvas.width, context.canvas.height);
}

/** Chops the main button in step with the export, or makes it whole again when given null. */
function showProgress(progress) {
  document.body.classList.toggle('exporting', progress !== null);
  const slices = [...makeButton.querySelectorAll('.slice')];
  slices.forEach((slice, index) => slice.classList.toggle('cut', progress !== null && progress >= (index + 1) / slices.length));
  makeButton.style.setProperty('--progress', progress ?? 0);
  makeButton.style.setProperty('--chopped', Math.floor((progress ?? 0) * slices.length) / slices.length);
  makeButton.querySelector('.label').textContent = progress === null ? 'Chop it!' : `${Math.round(progress * 100)}%`;
}

/** Puts the finished GIF on the board, or clears it when the picture or a setting changes. */
function showResult(url) {
  element('gif').hidden = element('download').hidden = !url;
  if (url) element('gif').src = url;
}

/** Keeps the live preview looping whenever no export is using the renderer. */
function animate() {
  requestAnimationFrame(animate);
  if (!simulation || isExporting || !isPlaying || !element('gif').hidden) return;
  const time = (performance.now() - startedAt) / 1000;
  if (time > simulation.seconds) {
    simulation.reset();
    startedAt = performance.now();
  } else {
    // Cap catch-up so a slow device plays in slow motion instead of freezing.
    if (time - simulation.time > 0.1) startedAt = performance.now() - (simulation.time + 0.1) * 1000;
    draw(stageContext, (performance.now() - startedAt) / 1000);
  }
}

/** Swaps in a new picture from a blob; ignores stale loads if the user picks another quickly. */
async function loadBlob(blob, name) {
  if (isExporting) return;
  const load = ++loadCount;
  const url = URL.createObjectURL(blob);
  try {
    const loaded = await readPicture(url);
    if (load !== loadCount || isExporting) return;
    picture = loaded;
    fileName = name.replace(/\.[^.]*$/, '') || 'picture';
    showResult(null);
    report('');
    paintPage(picture);
    restart();
  } catch {
    report('That file could not be read as an image. Try a PNG, JPG or WebP.', true);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Renders the whole run frame by frame into a GIF, independent of real time, and offers the download. */
async function exportGif() {
  if (!picture || isExporting) return;
  restart();
  isExporting = true;
  form.inert = true;
  showResult(null);
  showProgress(0);
  const worker = new Worker(new URL('./gif.worker.js', import.meta.url), { type: 'module' });
  const ask = (message, transfer = []) => new Promise((resolve, reject) => {
    worker.onmessage = ({ data }) => resolve(data);
    worker.onerror = (event) => reject(new Error(event.message || 'GIF encoder stopped'));
    worker.postMessage(message, transfer);
  });
  try {
    const canvas = document.createElement('canvas');
    const scale = Number(form.elements.size.value) / Math.max(stage.width, stage.height);
    canvas.width = Math.round(stage.width * scale);
    canvas.height = Math.round(stage.height * scale);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const capture = (time) => {
      draw(context, time);
      stageContext.drawImage(canvas, 0, 0, stage.width, stage.height);
      return context.getImageData(0, 0, canvas.width, canvas.height).data;
    };

    const moments = [0, 0.12, 0.25, 0.4, 0.55, 0.7, 0.85, 1, 1];
    const samples = new Uint32Array(moments.length * Math.ceil((canvas.width * canvas.height) / 5));
    let sampleCount = 0;
    for (const moment of moments) {
      const pixels = new Uint32Array(capture(moment * simulation.seconds).buffer);
      for (let index = 0; index < pixels.length; index += 5) samples[sampleCount++] = pixels[index];
      await new Promise((resolve) => { setTimeout(resolve); });
    }
    const sampleBytes = new Uint8Array(samples.buffer, 0, sampleCount * 4);
    await ask({ type: 'palette', pixels: sampleBytes }, [samples.buffer]);

    simulation.reset();
    const frameCount = Math.round(simulation.seconds * FRAMES_PER_SECOND);
    for (let frame = 0; frame <= frameCount; frame++) {
      const pixels = capture(frame / FRAMES_PER_SECOND);
      await ask({ type: 'frame', pixels, width: canvas.width, height: canvas.height, delay: 1000 / FRAMES_PER_SECOND }, [pixels.buffer]);
      showProgress(frame / frameCount);
    }
    const { bytes } = await ask({ type: 'finish' });
    URL.revokeObjectURL(resultUrl);
    resultUrl = URL.createObjectURL(new Blob([bytes], { type: 'image/gif' }));
    const download = element('download');
    download.href = resultUrl;
    download.download = `${fileName}-cut.gif`;
    element('download-size').textContent = `${(bytes.length / 1e6).toFixed(1)} MB`;
    showResult(resultUrl);
    report('Your GIF is ready.');
    download.focus();
  } catch (error) {
    console.error(error);
    report('The GIF could not be made. Try a smaller size or fewer pieces.', true);
  } finally {
    worker.terminate();
    isExporting = false;
    form.inert = false;
    showProgress(null);
    restart();
  }
}

/** Connects every input: picker, drop, paste, settings, replay and export. */
function connectInputs() {
  element('file').addEventListener('change', ({ target }) => {
    if (target.files[0]) loadBlob(target.files[0], target.files[0].name);
    target.value = '';
  });
  addEventListener('dragover', (event) => {
    event.preventDefault();
    document.body.classList.add('dragging');
  });
  addEventListener('dragleave', (event) => {
    if (!event.relatedTarget) document.body.classList.remove('dragging');
  });
  addEventListener('drop', (event) => {
    event.preventDefault();
    document.body.classList.remove('dragging');
    const file = event.dataTransfer.files[0];
    if (file) loadBlob(file, file.name);
  });
  addEventListener('paste', (event) => {
    const file = event.clipboardData.files[0];
    if (file) loadBlob(file, file.name);
  });
  form.addEventListener('change', ({ target }) => {
    if (target.type !== 'radio') return;
    showResult(null);
    report('');
    if (target.name === 'detail') restart();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    exportGif();
  });
  element('replay').addEventListener('click', () => {
    isPlaying = true;
    showResult(null);
    restart();
  });
}

connectInputs();
try {
  clayScene = new ClayScene();
  loadBlob(await (await fetch(sampleUrl)).blob(), 'sample.svg');
  animate();
} catch (error) {
  console.error(error);
  makeButton.disabled = true;
  report('This page needs WebGL, and your browser did not start it.', true);
}
