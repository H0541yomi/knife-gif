import './style.css';
import sampleUrl from './sample.svg?url';
import { ClayScene } from './scene.js';
import { createAverager, Simulation } from './simulation.js';

const FRAMES_PER_SECOND = 20;
const HOLD_SECONDS = 1.5;
const MAX_SAMPLE_SIZE = 768;
const MAX_ASPECT = 2.6;

const element = (id) => document.getElementById(id);
const form = element('controls');
const stage = element('stage');
const stageContext = stage.getContext('2d');
const statusText = element('status');
const makeButton = element('make');
const result = element('result');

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
  return { average, aspect: width / height, handleColor: pickHandleColor(average) };
}

/** Finds the picture's most vivid area so the knife handle matches it, as in the original clip. */
function pickHandleColor(average) {
  let best = [0.01, 0.24, 0.1];
  let bestVividness = 0.12;
  for (let index = 0; index < 256; index++) {
    const x = index % 16;
    const y = index >> 4;
    const color = average(x / 16, y / 16, (x + 1) / 16, (y + 1) / 16);
    const vividness = Math.max(...color) - Math.min(...color);
    if (vividness > bestVividness) {
      bestVividness = vividness;
      best = color.map((channel) => channel * 0.6);
    }
  }
  return best;
}

/** Rebuilds the run from the current picture and settings, then starts it from the uncut slab. */
function restart() {
  if (!picture || isExporting) return;
  simulation = new Simulation({ ...picture, detail: Number(form.elements.detail.value), seconds: Number(form.elements.seconds.value) });
  clayScene.prepare(simulation, picture.handleColor);
  stage.width = clayScene.canvas.width;
  stage.height = clayScene.canvas.height;
  stage.style.aspectRatio = `${stage.width} / ${stage.height}`;
  startedAt = performance.now();
  draw(stageContext, 0);
}

/** Draws one moment, clay plus closing caption, into any 2D canvas; preview and export both use it. */
function draw(context, time) {
  simulation.advanceTo(time);
  clayScene.render(simulation);
  const { width, height } = context.canvas;
  context.imageSmoothingQuality = 'high';
  context.drawImage(clayScene.canvas, 0, 0, width, height);
  const caption = form.elements.caption.value.trim();
  const opacity = Math.min(1, Math.max(0, (time - simulation.plan.cutsEnd - 0.7) / 0.35));
  if (!caption || !opacity) return;
  context.save();
  context.globalAlpha = opacity;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  const font = (size) => `800 ${size}px ui-rounded, "Hiragino Maru Gothic ProN", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif`;
  let size = Math.min(width, height) * 0.13;
  context.font = font(size);
  size *= Math.min(1, (width * 0.84) / context.measureText(caption).width);
  context.font = font(size);
  context.lineJoin = 'round';
  context.lineWidth = size * 0.16;
  context.strokeStyle = 'rgba(40, 28, 20, 0.75)';
  context.strokeText(caption, width / 2, height * 0.8);
  context.fillStyle = '#fff';
  context.fillText(caption, width / 2, height * 0.8);
  context.restore();
}

/** Keeps the live preview looping whenever no export is using the renderer. */
function animate() {
  requestAnimationFrame(animate);
  if (!simulation || isExporting || !isPlaying) return;
  const time = (performance.now() - startedAt) / 1000;
  if (time > simulation.seconds + HOLD_SECONDS) {
    simulation.reset();
    startedAt = performance.now();
  } else if (time <= simulation.seconds + 0.1) {
    // Cap catch-up so a slow device plays in slow motion instead of freezing.
    if (time - simulation.time > 0.1 && time < simulation.seconds) startedAt = performance.now() - (simulation.time + 0.1) * 1000;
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
    result.hidden = true;
    report('');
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
  document.body.classList.add('exporting');
  result.hidden = true;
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

    report('Mixing colours…');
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
      const delay = frame === frameCount ? HOLD_SECONDS * 1000 : 1000 / FRAMES_PER_SECOND;
      await ask({ type: 'frame', pixels, width: canvas.width, height: canvas.height, delay }, [pixels.buffer]);
      report(`Cutting… ${Math.round((frame / frameCount) * 100)}%`);
      makeButton.style.setProperty('--progress', frame / frameCount);
    }
    const { bytes } = await ask({ type: 'finish' });
    URL.revokeObjectURL(resultUrl);
    resultUrl = URL.createObjectURL(new Blob([bytes], { type: 'image/gif' }));
    element('gif').src = resultUrl;
    const download = element('download');
    download.href = resultUrl;
    download.download = `${fileName}-cut.gif`;
    element('download-size').textContent = `${(bytes.length / 1e6).toFixed(1)} MB`;
    result.hidden = false;
    report('');
    download.focus({ preventScroll: true });
    result.scrollIntoView({ block: 'nearest', behavior: isPlaying ? 'smooth' : 'auto' });
  } catch (error) {
    console.error(error);
    report('The GIF could not be made. Try a smaller size or fewer pieces.', true);
  } finally {
    worker.terminate();
    isExporting = false;
    form.inert = false;
    document.body.classList.remove('exporting');
    makeButton.style.removeProperty('--progress');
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
  form.addEventListener('input', ({ target }) => {
    element('seconds-value').textContent = `${form.elements.seconds.value} s`;
    if (target.name === 'detail' || target.name === 'seconds') restart();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    exportGif();
  });
  element('replay').addEventListener('click', () => {
    isPlaying = true;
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
