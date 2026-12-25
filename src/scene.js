import * as THREE from 'three';
import { BLUE, FIELDS, GREEN, LEAN_X, LEAN_Z, OFFSET_X, OFFSET_Z, RADIUS, RED, SLAB_THICKNESS, SQUASH } from './simulation.js';

/** Longest side of the internal render; exports are downsampled from it for smooth edges. */
const RENDER_SIZE = 1280;

/**
 * One rounded box shared by every piece, so 16k pieces cost a single draw call.
 * Stores corner signs in `position` and the sphere direction in `normal`; the shader inflates them per instance.
 */
function createPieceGeometry(roundness) {
  const segments = roundness * 2 + 1;
  const box = new THREE.BoxGeometry(2, 2, 2, segments, segments, segments);
  const { position, normal } = box.attributes;
  const direction = new THREE.Vector3();
  for (let index = 0; index < position.count; index++) {
    const coordinates = [position.getX(index), position.getY(index), position.getZ(index)];
    const signs = coordinates.map(Math.sign);
    const bend = coordinates.map((value, axis) => (
      signs[axis] * Math.tan(((Math.abs(value) - 1 / segments) / (1 - 1 / segments)) * (Math.PI / 4))));
    direction.set(...bend).normalize();
    position.setXYZ(index, ...signs);
    normal.setXYZ(index, direction.x, direction.y, direction.z);
  }
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setIndex(box.index);
  geometry.setAttribute('position', position);
  geometry.setAttribute('normal', normal);
  return geometry;
}

/** Teaches a stock material to place, round and lean the instanced pieces, for both colour and shadow passes. */
function patchPieceMaterial(material) {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec3 pieceCenter; attribute vec3 pieceHalf; attribute float pieceRadius; attribute vec2 pieceLean;`)
      .replace('#include <beginnormal_vertex>', `
        vec3 objectNormal = normalize(normal + vec3(position.x, 0.0, position.z) * 0.07);`)
      .replace('#include <begin_vertex>', `
        vec3 transformed = position * (pieceHalf - pieceRadius) + normal * pieceRadius;
        transformed.xz += pieceLean * (transformed.y / pieceHalf.y * 0.5 + 0.5);
        transformed += pieceCenter;`);
  };
  return material;
}

/** Paints a pale plank texture so the app ships no image files. */
function createWoodTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1024;
  const context = canvas.getContext('2d');
  context.fillStyle = '#e9c792';
  context.fillRect(0, 0, 1024, 1024);
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let index = 0; index < 900; index++) {
    const isLight = random() > 0.5;
    context.fillStyle = isLight ? `rgba(255,232,190,${random() * 0.22})` : `rgba(176,122,62,${random() * 0.13})`;
    const x = random() * 1024;
    const y = random() * 1400 - 400;
    context.fillRect(x, y, 1 + random() * (index % 9 ? 4 : 34), 250 + random() * 1100);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.MirroredRepeatWrapping;
  texture.repeat.set(3, 3);
  texture.anisotropy = 8;
  return texture;
}

/** Builds a softbox studio for reflections: the bright panels are what make the clay look glossy. */
function createStudio(renderer) {
  const studio = new THREE.Scene();
  studio.background = new THREE.Color(0.42, 0.42, 0.44);
  const addPanel = (width, height, brightness, position) => {
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(width, height),
      new THREE.MeshBasicMaterial({ color: new THREE.Color().setScalar(brightness), side: THREE.DoubleSide }));
    panel.position.set(...position);
    panel.lookAt(0, 0, 0);
    studio.add(panel);
  };
  addPanel(5, 1.6, 13, [-2, 4, -5.5]);
  addPanel(1.2, 4, 7, [-6, 4, -1]);
  addPanel(5, 0.8, 3, [3, 3, 6]);
  const generator = new THREE.PMREMGenerator(renderer);
  const { texture } = generator.fromScene(studio, 0.01);
  generator.dispose();
  return texture;
}

/** Models the knife with its cutting edge on y = 0, heel at the origin and handle along +x. */
function createKnife(handleMaterial) {
  const knife = new THREE.Group();
  const length = 7.6;
  const height = 0.92;
  const half = 0.035;
  // Wedge cross-section, sheared at the heel to match the slanted end in the reference.
  const section = [[0, 0], [half, 0.26], [half, height], [-half, height], [-half, 0.26]];
  const vertices = [];
  const corner = ([across, up], end) => [end ? -length : up * 0.28 - 0.26, up, across];
  section.forEach((from, index) => {
    const to = section[(index + 1) % section.length];
    vertices.push(...corner(from, 0), ...corner(to, 0), ...corner(to, 1));
    vertices.push(...corner(from, 0), ...corner(to, 1), ...corner(from, 1));
  });
  for (let index = 1; index < section.length - 1; index++) {
    vertices.push(...corner(section[0], 0), ...corner(section[index + 1], 0), ...corner(section[index], 0));
  }
  const bladeGeometry = new THREE.BufferGeometry();
  bladeGeometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  bladeGeometry.computeVertexNormals();
  const steel = new THREE.MeshStandardMaterial({ color: '#ccd3d2', metalness: 0.4, roughness: 0.3, side: THREE.DoubleSide });
  const ferrule = new THREE.MeshStandardMaterial({ color: '#eef0ef', metalness: 0.35, roughness: 0.3 });
  const addRod = (material, start, rodLength, startRadius, endRadius) => {
    const rod = new THREE.Mesh(new THREE.CylinderGeometry(endRadius, startRadius, rodLength, 28), material);
    rod.rotation.z = -Math.PI / 2;
    rod.position.set(start + rodLength / 2, height * 0.62, 0);
    knife.add(rod);
  };
  knife.add(new THREE.Mesh(bladeGeometry, steel));
  addRod(ferrule, -0.12, 0.62, 0.14, 0.19);
  addRod(handleMaterial, 0.5, 3.2, 0.19, 0.21);
  knife.traverse((part) => { part.castShadow = true; });
  return knife;
}

/** Turns simulation state into pixels; one instance serves both live preview and GIF export. */
export class ClayScene {
  /** Creates the renderer, lights, board, knife and instanced clay. */
  constructor() {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.canvas = this.renderer.domElement;
    this.scene = new THREE.Scene();
    this.scene.environment = createStudio(this.renderer);
    this.scene.environmentIntensity = 0.62;
    this.camera = new THREE.PerspectiveCamera(26, 1, 1, 60);

    const sun = new THREE.DirectionalLight('#fff6e8', 2.05);
    sun.position.set(-5.2, 8, -2.2);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.radius = 2.5;
    sun.shadow.normalBias = 0.012;
    sun.shadow.bias = -0.0006;
    Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 1, far: 20 });
    this.scene.add(sun);

    // Shadowless fill from the viewer's side keeps the front walls coloured instead of grey.
    const fill = new THREE.DirectionalLight('#ffffff', 1.1);
    fill.position.set(1, 1.6, 6);
    this.scene.add(fill);

    const board = new THREE.Mesh(new THREE.PlaneGeometry(40, 40),
      new THREE.MeshStandardMaterial({ map: createWoodTexture(), roughness: 0.75 }));
    board.rotation.x = -Math.PI / 2;
    board.receiveShadow = true;
    this.scene.add(board);

    this.handleMaterial = new THREE.MeshPhysicalMaterial({ roughness: 0.35, clearcoat: 0.6, clearcoatRoughness: 0.15 });
    this.knife = createKnife(this.handleMaterial);
    this.scene.add(this.knife);

    this.geometries = [createPieceGeometry(5), createPieceGeometry(1)];
    this.clay = new THREE.Mesh(this.geometries[0], patchPieceMaterial(
      new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.42, clearcoat: 0.55, clearcoatRoughness: 0.12 })));
    this.clay.customDepthMaterial = patchPieceMaterial(new THREE.MeshDepthMaterial());
    this.clay.castShadow = this.clay.receiveShadow = true;
    this.clay.frustumCulled = false;
    this.scene.add(this.clay);
  }

  /** Reallocates buffers and reframes the camera for a new picture shape. */
  prepare(simulation, handleColor) {
    const capacity = simulation.plan.columns * simulation.plan.rows;
    this.buffers = {};
    for (const [name, size] of [['pieceCenter', 3], ['pieceHalf', 3], ['pieceRadius', 1], ['pieceLean', 2], ['color', 3]]) {
      this.buffers[name] = new THREE.InstancedBufferAttribute(new Float32Array(capacity * size), size)
        .setUsage(THREE.DynamicDrawUsage);
    }
    for (const geometry of this.geometries) {
      geometry.dispose();
      for (const [name, attribute] of Object.entries(this.buffers)) geometry.setAttribute(name, attribute);
    }
    this.handleMaterial.color.setRGB(...handleColor);

    const aspect = Math.min(16 / 9, Math.max(0.75, (simulation.width + 0.6) / (simulation.depth + 0.6)));
    const long = RENDER_SIZE;
    this.renderer.setSize(...(aspect >= 1 ? [long, Math.round(long / aspect)] : [Math.round(long * aspect), long]), false);
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.frameSlab(simulation.width / 2, simulation.depth / 2);
  }

  /** Backs the camera away until every slab corner sits inside the frame margin. */
  frameSlab(halfWidth, halfDepth) {
    const direction = new THREE.Vector3(-0.012, 1, 0.3).normalize();
    const corner = new THREE.Vector3();
    for (let distance = 6; distance < 40; distance += 0.1) {
      this.camera.position.copy(direction).multiplyScalar(distance);
      this.camera.lookAt(0, 0.2, 0);
      this.camera.updateMatrixWorld();
      let reach = 0;
      for (const [x, y, z] of [[-1, 1, -1], [1, 1, -1], [-1, 1, 1], [1, 1, 1], [-1, 0, 1], [1, 0, 1]]) {
        corner.set(x * halfWidth, y * SLAB_THICKNESS, z * halfDepth).project(this.camera);
        reach = Math.max(reach, Math.abs(corner.x), Math.abs(corner.y));
      }
      if (reach < 0.87) return;
    }
  }

  /** Copies the simulation's current moment to the GPU and draws it. */
  render(simulation) {
    const { pieces, columnEdges, rowEdges, width, depth, knife } = simulation;
    const { pieceCenter, pieceHalf, pieceRadius, pieceLean, color } = this.buffers;
    const columns = columnEdges.length - 1;
    const rows = rowEdges.length - 1;
    for (let row = 0, index = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++, index++) {
        const here = index * FIELDS;
        const offsetX = pieces[here + OFFSET_X];
        const offsetZ = pieces[here + OFFSET_Z];
        // Overlap with a neighbour reads as the clay being squeezed narrower.
        const left = column > 0 ? Math.max(0, pieces[here - FIELDS + OFFSET_X] - offsetX) / 2 : 0;
        const right = column + 1 < columns ? Math.max(0, offsetX - pieces[here + FIELDS + OFFSET_X]) / 2 : 0;
        const back = row > 0 ? Math.max(0, pieces[here - columns * FIELDS + OFFSET_Z] - offsetZ) / 2 : 0;
        const front = row + 1 < rows ? Math.max(0, offsetZ - pieces[here + columns * FIELDS + OFFSET_Z]) / 2 : 0;
        const fullWidth = (columnEdges[column + 1] - columnEdges[column]) * width;
        const fullDepth = (rowEdges[row + 1] - rowEdges[row]) * depth;
        const squash = pieces[here + SQUASH];
        const halfWidth = Math.max(fullWidth * 0.3, (fullWidth - left - right) / 2);
        const halfDepth = Math.max(fullDepth * 0.3, (fullDepth - back - front) / 2);
        const squeeze = (fullWidth * fullDepth) / (4 * halfWidth * halfDepth) - 1;
        const halfHeight = (SLAB_THICKNESS / 2) * (1 + squash + Math.min(0.25, squeeze * 0.5));
        pieceCenter.setXYZ(index, (columnEdges[column] + columnEdges[column + 1] - 1) * width / 2 + offsetX + (left - right) / 2,
          halfHeight, (rowEdges[row] + rowEdges[row + 1] - 1) * depth / 2 + offsetZ + (back - front) / 2);
        pieceHalf.setXYZ(index, halfWidth, halfHeight, halfDepth);
        pieceRadius.setX(index, Math.min(pieces[here + RADIUS], halfWidth * 0.9, halfDepth * 0.9));
        pieceLean.setXY(index, pieces[here + LEAN_X], pieces[here + LEAN_Z]);
        color.setXYZ(index, pieces[here + RED], pieces[here + GREEN], pieces[here + BLUE]);
      }
    }
    for (const attribute of Object.values(this.buffers)) attribute.needsUpdate = true;
    this.clay.geometry = this.geometries[columns * rows > 1100 ? 1 : 0];
    this.clay.geometry.instanceCount = columns * rows;
    this.knife.position.set(knife.x, knife.y, knife.z);
    this.knife.rotation.y = knife.angle;
    this.renderer.render(this.scene, this.camera);
  }
}
