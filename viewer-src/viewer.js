// Anvil R&D product viewer. Source for /js/viewer.js (bundled with three.js by esbuild; no CDN).
// Rebuild: cd /workspace/architect/viewer-src && npm run build
// Markup: <div class="viewer" data-model="/models/x.glb"><img class="viewer-fallback" ...><div class="viewer-ui">...</div></div>
import { WebGLRenderer, Scene, PerspectiveCamera, AmbientLight, DirectionalLight, HemisphereLight,
  MeshStandardMaterial, Box3, Vector3, GridHelper, Color, EdgesGeometry, LineSegments, LineBasicMaterial, SRGBColorSpace } from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

function hasWebGL() {
  try { const c = document.createElement("canvas"); return !!(window.WebGLRenderingContext && (c.getContext("webgl2") || c.getContext("webgl"))); }
  catch (e) { return false; }
}

function initViewer(el) {
  const status = el.querySelector("[data-viewer-status]");
  const say = (t) => { if (status) status.textContent = t; };
  if (!hasWebGL()) { el.classList.add("no-webgl"); say("3D preview unavailable: showing image"); return; }
  const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power", preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = SRGBColorSpace;
  const canvas = renderer.domElement;
  canvas.className = "viewer-canvas";
  canvas.setAttribute("aria-label", el.getAttribute("data-label") || "Interactive 3D model");
  canvas.setAttribute("role", "img");
  el.insertBefore(canvas, el.firstChild);

  const scene = new Scene();
  const camera = new PerspectiveCamera(35, 1, 0.001, 10);
  scene.add(new HemisphereLight(0xcfefff, 0x1a1208, 0.9));
  scene.add(new AmbientLight(0xffffff, 0.25));
  const key = new DirectionalLight(0xffffff, 2.2); key.position.set(1, 1.4, 1.2); scene.add(key);
  const rim = new DirectionalLight(0x3fe0ff, 1.6); rim.position.set(-1.2, 0.6, -1); scene.add(rim);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true; controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.autoRotate = !reduce; controls.autoRotateSpeed = 1.6;
  controls.minPolarAngle = 0.05; controls.maxPolarAngle = Math.PI - 0.05;

  const resize = () => {
    const w = el.clientWidth, h = el.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.updateProjectionMatrix();
  };
  if (window.ResizeObserver) new ResizeObserver(resize).observe(el); else window.addEventListener("resize", resize);
  resize();

  let home = null;
  say("loading model...");
  new GLTFLoader().load(el.getAttribute("data-model"), (gltf) => {
    const root = gltf.scene;
    const mat = new MeshStandardMaterial({ color: new Color(el.getAttribute("data-color") || "#ffb547"), roughness: 0.55, metalness: 0.05, flatShading: true });
    root.traverse((o) => {
      if (o.isMesh) {
        o.material = mat;
        const edges = new LineSegments(new EdgesGeometry(o.geometry, 32), new LineBasicMaterial({ color: 0x5a3a10, transparent: true, opacity: 0.55 }));
        o.add(edges);
      }
    });
    scene.add(root);
    const box = new Box3().setFromObject(root);
    const size = box.getSize(new Vector3()), center = box.getCenter(new Vector3());
    root.position.sub(center);
    const r = size.length() / 2;
    const grid = new GridHelper(r * 3, 24, 0x3fe0ff, 0x1c2631);
    grid.position.y = -size.y / 2 - 0.0005;
    grid.material.transparent = true; grid.material.opacity = 0.5;
    scene.add(grid);
    const vf = (camera.fov * Math.PI / 180) / 2, hf = Math.atan(Math.tan(vf) * Math.max(camera.aspect, 0.3));
    const dist = r / Math.sin(Math.min(vf, hf)) * 1.0;
    const ty = -size.y * 0.05; // aim a bit low so the control bar does not cover the part
    camera.position.set(dist * 0.55, dist * 0.32, dist * 0.78);
    camera.near = dist / 100; camera.far = dist * 10; camera.updateProjectionMatrix();
    controls.target.set(0, ty, 0);
    controls.minDistance = dist * 0.35; controls.maxDistance = dist * 2.5;
    controls.update();
    home = { pos: camera.position.clone(), ty };
    el.classList.add("ready");
    say(window.matchMedia("(pointer: coarse)").matches ? "drag to spin · pinch to zoom" : "drag to rotate · scroll to zoom");
  }, undefined, () => { el.classList.add("no-webgl"); say("3D preview failed to load: showing image"); });

  const rotBtn = el.querySelector("[data-viewer-rotate]");
  const sync = () => { if (rotBtn) { rotBtn.setAttribute("aria-pressed", String(controls.autoRotate)); rotBtn.textContent = controls.autoRotate ? "[ pause ]" : "[ rotate ]"; } };
  if (rotBtn) rotBtn.addEventListener("click", () => { controls.autoRotate = !controls.autoRotate; sync(); });
  const resetBtn = el.querySelector("[data-viewer-reset]");
  if (resetBtn) resetBtn.addEventListener("click", () => { if (home) { camera.position.copy(home.pos); controls.target.set(0, home.ty, 0); controls.update(); } });
  sync();

  // Only render while on screen.
  let visible = true;
  if (window.IntersectionObserver) new IntersectionObserver((es) => { visible = es[0].isIntersecting; }).observe(el);
  const loop = () => {
    requestAnimationFrame(loop);
    if (!visible || document.hidden) return;
    controls.update();
    renderer.render(scene, camera);
  };
  loop();
}

document.querySelectorAll(".viewer[data-model]").forEach(initViewer);
