// The slowly turning shape on the home page, in the site's brand colors.
import * as THREE from 'three';

export function startHero3d(container, color, accent) {
  const renderer = new THREE.WebGLRenderer({ antialias: window.devicePixelRatio < 2, alpha: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  container.append(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
  camera.position.set(0, 0, 7.2);

  scene.add(new THREE.HemisphereLight(0xffffff, 0x887766, 2.2));
  const key = new THREE.DirectionalLight(0xffffff, 2.2);
  key.position.set(3, 4, 5);
  scene.add(key);
  const rim = new THREE.DirectionalLight(new THREE.Color(accent), 1.6);
  rim.position.set(-4, -2, -3);
  scene.add(rim);

  // Fine ridges across the surface, like the layer lines of a 3D print.
  const geom = new THREE.TorusKnotGeometry(1.15, 0.38, 240, 36);
  const pos = geom.attributes.position;
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  geom.computeVertexNormals();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    n.fromBufferAttribute(geom.attributes.normal, i);
    v.addScaledVector(n, Math.sin(v.y * 34) * 0.012);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geom.computeVertexNormals();
  const mesh = new THREE.Mesh(geom, new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness: 0.42, metalness: 0.05 }));
  mesh.rotation.set(0.5, 0.2, 0);
  scene.add(mesh);

  const resize = () => {
    const w = container.clientWidth || 1;
    const h = container.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  new ResizeObserver(resize).observe(container);
  resize();

  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Turn only while it's on screen, at up to 30 frames a second: it moves
  // slowly, and this keeps phones cool and the page quick to respond.
  let t = 0;
  let last = 0;
  let frame = 0;
  let visible = true;
  const draw = () => {
    mesh.rotation.y = 0.2 + t * 0.25;
    mesh.rotation.x = 0.5 + Math.sin(t * 0.4) * 0.12;
    mesh.position.y = Math.sin(t * 0.8) * 0.08;
    renderer.render(scene, camera);
  };
  const loop = (now) => {
    frame = requestAnimationFrame(loop);
    if (now - last < 32) return;
    t += Math.min(now - last, 100) / 1000;
    last = now;
    draw();
  };
  const run = () => {
    cancelAnimationFrame(frame);
    if (!still && visible && !document.hidden) frame = requestAnimationFrame((now) => { last = now; loop(now); });
  };
  draw();
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; run(); }).observe(container);
  document.addEventListener('visibilitychange', run);
}
