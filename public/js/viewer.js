// Interactive 3D preview for uploaded models: drag to rotate, scroll or pinch
// to zoom, right-drag (or two fingers) to pan.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';

const UNIT_SCALE = { mm: 1, cm: 10, in: 25.4 };

// Turns a color name like "Dark Blue" into something three.js can use.
export function colorFromName(name) {
  const n = String(name || '').toLowerCase().trim();
  if (/clear|transparent|translucent/.test(n)) return { hex: '#cfe8ff', transparent: true };
  if (/natural/.test(n)) return { hex: '#efe6cf' };
  if (/silk gold|^gold/.test(n)) return { hex: '#d4a72c', metal: true };
  if (/silver/.test(n)) return { hex: '#c0c4cc', metal: true };
  const ctx = document.createElement('canvas').getContext('2d');
  for (const candidate of [n.replace(/\s+/g, ''), n.split(/\s+/).pop()]) {
    ctx.fillStyle = '#010203';
    ctx.fillStyle = candidate;
    if (ctx.fillStyle !== '#010203') return { hex: ctx.fillStyle };
  }
  return { hex: '#d9dde4' };
}

export class ModelViewer {
  constructor(container, { buildVolume = [256, 256, 256], background = '#181b22' } = {}) {
    this.container = container;
    this.buildVolume = buildVolume;
    // light or dark print bed, to suit the page
    this.light = new THREE.Color(background).getHSL({}).l > 0.5;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor(new THREE.Color(background));
    container.append(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 20000);
    this.camera.up.set(0, 1, 0);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
    const key = new THREE.DirectionalLight(0xffffff, 1.8);
    key.position.set(1, 2, 1.5);
    this.camera.add(key); // light follows the camera so the model is never dark
    this.scene.add(this.camera);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;

    this.bed = new THREE.Group();
    this.scene.add(this.bed);
    this.drawBed();

    this.material = new THREE.MeshStandardMaterial({ color: 0xd9dde4, roughness: 0.55, metalness: 0.05 });
    this.model = null;

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();

    // Draw only when something moved (plus a slow idle redraw as a safety
    // net), so a still model doesn't keep the phone's processor busy.
    this.dirty = true;
    this.controls.addEventListener('change', () => { this.dirty = true; });
    let last = 0;
    const loop = (now = 0) => {
      this.frame = requestAnimationFrame(loop);
      const moved = this.controls.update();
      if (moved || this.dirty || now - last > 500) {
        this.renderer.render(this.scene, this.camera);
        this.dirty = false;
        last = now;
      }
    };
    loop();
  }

  drawBed() {
    this.dirty = true;
    this.bed.clear();
    const [x, y, z] = this.buildVolume; // printer X/Y is the floor, Z is up
    const plate = new THREE.Mesh(
      new THREE.PlaneGeometry(x, y),
      new THREE.MeshBasicMaterial({ color: this.light ? 0xf1ebe4 : 0x2a2f3a, transparent: true, opacity: this.light ? 0.9 : 0.55, side: THREE.DoubleSide })
    );
    plate.rotation.x = -Math.PI / 2;
    this.bed.add(plate);

    const step = 10;
    const pts = [];
    for (let i = -x / 2; i <= x / 2 + 1e-6; i += step) pts.push(i, 0.01, -y / 2, i, 0.01, y / 2);
    for (let j = -y / 2; j <= y / 2 + 1e-6; j += step) pts.push(-x / 2, 0.01, j, x / 2, 0.01, j);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.bed.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: this.light ? 0xdcd2c7 : 0x3d4452 })));

    this.volumeBox = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(x, z, y)),
      new THREE.LineBasicMaterial({ color: this.light ? 0xb3a698 : 0x55607a, transparent: true, opacity: 0.6 })
    );
    this.volumeBox.position.y = z / 2;
    this.volumeBox.visible = false;
    this.bed.add(this.volumeBox);
  }

  resize() {
    this.dirty = true;
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  async load(file, ext, unit = 'mm') {
    const buf = await file.arrayBuffer();
    let object;
    if (ext === 'stl') {
      const geom = new STLLoader().parse(buf);
      geom.computeVertexNormals();
      object = new THREE.Mesh(geom, this.material);
    } else if (ext === 'obj') {
      object = new OBJLoader().parse(new TextDecoder().decode(buf));
    } else if (ext === '3mf') {
      object = new ThreeMFLoader().parse(buf);
    } else {
      throw new Error('Unsupported file type');
    }

    object.traverse((o) => {
      if (o.isMesh) {
        o.material = this.material;
        if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();
      }
    });

    // 3MF files carry their own units; STL and OBJ use what the customer picked.
    return this.place(object, ext === '3mf' ? 1 : UNIT_SCALE[unit] || 1);
  }

  // Shows a product's view-only preview (see lib/preview.js on the server).
  loadPreview(arrayBuffer) {
    this.dirty = true;
    const HEADER = 36;
    const dv = new DataView(arrayBuffer);
    if (arrayBuffer.byteLength < HEADER || dv.getUint32(0, true) !== 0x31565048) throw new Error('Not a preview');
    const tris = dv.getUint32(4, true);
    const key = dv.getUint32(8, true);
    const min = [0, 1, 2].map((a) => dv.getFloat32(12 + a * 4, true));
    const max = [0, 1, 2].map((a) => dv.getFloat32(24 + a * 4, true));
    const span = [0, 1, 2].map((a) => max[a] - min[a] || 1);

    // unscramble (xorshift32 keystream)
    const bytes = new Uint8Array(arrayBuffer.slice(HEADER));
    let x = key >>> 0 || 1;
    const next = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x; };
    const whole = bytes.length - (bytes.length % 4);
    const words = new DataView(bytes.buffer);
    for (let i = 0; i < whole; i += 4) words.setUint32(i, (words.getUint32(i, true) ^ next()) >>> 0, true);
    if (whole < bytes.length) {
      const k = next();
      for (let i = whole, b = 0; i < bytes.length; i++, b++) bytes[i] ^= (k >>> (8 * b)) & 0xff;
    }

    const q = new Uint16Array(bytes.buffer, 0, tris * 9);
    const pos = new Float32Array(tris * 9);
    for (let i = 0; i < pos.length; i++) {
      const a = i % 3;
      pos[i] = min[a] + (q[i] / 65535) * span[a];
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geom.computeVertexNormals();
    return this.place(new THREE.Mesh(geom, this.material), 1);
  }

  // keepView: leave the camera where the visitor put it (used by the live
  // keychain preview, which replaces the model on every keystroke).
  place(object, scale, { keepView = false } = {}) {
    this.dirty = true;
    const wrapper = new THREE.Group();
    object.scale.setScalar(scale);
    // 3D printing files are Z-up; three.js is Y-up.
    object.rotation.x = -Math.PI / 2;
    wrapper.add(object);
    wrapper.updateMatrixWorld(true);

    // Sit the model on the middle of the bed.
    const box = new THREE.Box3().setFromObject(wrapper);
    wrapper.position.set(-(box.min.x + box.max.x) / 2, -box.min.y, -(box.min.z + box.max.z) / 2);

    if (this.model) {
      this.scene.remove(this.model);
      this.model.traverse((o) => o.geometry?.dispose());
    }
    this.model = wrapper;
    this.scene.add(wrapper);
    if (!keepView) this.fit();
    return new THREE.Box3().setFromObject(wrapper).getSize(new THREE.Vector3());
  }

  fit() {
    this.dirty = true;
    if (!this.model) return;
    const box = new THREE.Box3().setFromObject(this.model);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(size.length() / 2, 5);
    const dist = radius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2)) * 1.1;
    const dir = new THREE.Vector3(1, 0.8, 1.2).normalize();
    this.camera.position.copy(center).addScaledVector(dir, dist);
    this.camera.near = dist / 100;
    this.camera.far = dist * 100;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(center);
    this.controls.update();
  }

  setColor(name) {
    this.dirty = true;
    const c = colorFromName(name);
    this.material.color.set(c.hex);
    this.material.transparent = Boolean(c.transparent);
    this.material.opacity = c.transparent ? 0.6 : 1;
    this.material.metalness = c.metal ? 0.6 : 0.05;
    this.material.roughness = c.metal ? 0.35 : 0.55;
    this.material.needsUpdate = true;
  }

  setWireframe(on) {
    this.dirty = true;
    this.material.wireframe = on;
  }

  setAutoRotate(on) {
    this.dirty = true;
    this.controls.autoRotate = on;
    this.controls.autoRotateSpeed = 2;
  }

  showBuildVolume(on) {
    this.dirty = true;
    this.volumeBox.visible = on;
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
