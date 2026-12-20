import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { hologram, personaPalettes, type HoloState } from "@myai/design-tokens";
import type { AvatarConfig } from "@/lib/avatars";
import type { Portrait } from "@/lib/customBody";

/**
 * Three.js hologram assistant on a projection podium.
 *
 * States drive light colour and behaviour. Colours come from the selected persona's palette
 * (design tokens, setPalette); each state is a shade of that persona's accent:
 *   idle              pale tone, a slow breathing shimmer across the bust, blinking
 *   listening         light tone, rings sweep in toward the head
 *   thinking          hue-shifted tone, a bright band climbs the bust with a sparse twinkle, scan rings
 *   speaking          full accent, pulses radiate from the mouth with each word, floor light waves
 *
 * The built-in figure is a voxel bust: small boxes in an InstancedMesh, sampled from a head-and-shoulders
 * field, one silhouette per body (lib/avatars.ts). It floats in the beam above the podium. Phones get fewer
 * boxes, and prefers-reduced-motion holds every pattern still. A rigged .glb model replaces it only when one
 * is present; none ships today. The Custom body is different: a front-view relief of the user's photo in its own
 * colours, with brightness for depth and a persona-coloured rim that carries the state glows.
 */

export type HoloMode = HoloState;
export type AvatarStatus = { id: string; kind: "model" | "builtin" };

export type HoloScene = {
  setMode: (mode: HoloMode) => void;
  /** Colours for the four states, from the selected persona's palette. */
  setPalette: (states: Record<HoloMode, string>) => void;
  /** For the custom body, `portrait` is the photo's colour grid; the presets ignore it. */
  setAvatar: (avatar: AvatarConfig, portrait?: Portrait | null) => void;
  /** Call on each spoken word to drive lip sync. */
  pulseWord: () => void;
  /** Rotate the camera to look from an angle in radians (0 = front, PI = back). */
  viewFrom: (angle: number) => void;
  setAutoRotate: (on: boolean) => void;
  dispose: () => void;
};

function toColors(states: Record<HoloMode, string>): Record<HoloMode, THREE.Color> {
  return {
    idle: new THREE.Color(states.idle),
    listening: new THREE.Color(states.listening),
    thinking: new THREE.Color(states.thinking),
    speaking: new THREE.Color(states.speaking),
  };
}

/** Works for static, skinned and morphing meshes, so the overlay follows an animated avatar. */
const HOLO_VERT = /* glsl */ `
  #include <common>
  #include <morphtarget_pars_vertex>
  #include <skinning_pars_vertex>
  varying vec3 vNormal;
  varying vec3 vView;
  varying vec3 vWorld;
  void main() {
    #include <beginnormal_vertex>
    #include <morphnormal_vertex>
    #include <skinbase_vertex>
    #include <skinnormal_vertex>
    #include <defaultnormal_vertex>
    #include <begin_vertex>
    #include <morphtarget_vertex>
    #include <skinning_vertex>
    vec4 world = modelMatrix * vec4(transformed, 1.0);
    vWorld = world.xyz;
    vec4 mv = viewMatrix * world;
    vView = normalize(-mv.xyz);
    vNormal = normalize(transformedNormal);
    gl_Position = projectionMatrix * mv;
  }
`;

const HOLO_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uTime;
  uniform float uIntensity;
  uniform float uBase;
  uniform float uBand;
  varying vec3 vNormal;
  varying vec3 vView;
  varying vec3 vWorld;
  void main() {
    float fres = pow(1.0 - abs(dot(normalize(vNormal), normalize(vView))), 2.2);
    float scan = 0.6 + 0.4 * sin(vWorld.y * 160.0 - uTime * 8.0);
    float band = 1.0 - smoothstep(0.0, 0.035, abs(fract(vWorld.y * 0.45 - uTime * 0.35) - 0.5));
    float flicker = 0.94 + 0.06 * sin(uTime * 41.0) * sin(uTime * 13.0);
    float alpha = (uBase + fres * 0.95) * scan * flicker * uIntensity + band * uBand;
    vec3 col = uColor * (0.55 + fres * 1.3) + uColor * band * 0.8;
    gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
  }
`;

type FrameState = {
  t: number;
  dt: number;
  mode: HoloMode;
  since: number;
  yaw: number;
  hx: number;
  hz: number;
  mouthOpen: number;
  lid: number;
  smiling: boolean;
};

type Rig = {
  root: THREE.Object3D;
  update: (s: FrameState) => void;
  dispose: () => void;
};

export function createHoloScene(
  container: HTMLElement,
  onAvatarStatus?: (status: AvatarStatus) => void,
): HoloScene {
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Renderer, scene, camera ---------------------------------------------------------------
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.setClearColor(hologram.bg, 1);
  container.appendChild(renderer.domElement);
  renderer.domElement.style.display = "block";
  renderer.domElement.style.touchAction = "none";

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(hologram.bg, 0.14);
  // Studio-style image-based lighting so photoreal skin, hair and fabric read correctly.
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = envTex;
  scene.environmentIntensity = 0.55;

  const camera = new THREE.PerspectiveCamera(32, 1, 0.05, 60);
  camera.position.set(0, 1.05, 3.9);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0.95, 0);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.minDistance = 1.4;
  controls.maxDistance = 5.5;
  controls.minPolarAngle = 0.35;
  controls.maxPolarAngle = 1.65;
  controls.rotateSpeed = 0.7;
  controls.autoRotateSpeed = 0.6;
  controls.update();

  // Shared uniforms: every hologram material reads the same colour and clock.
  let modeColors = toColors(personaPalettes["hang-tuah"].states);
  const uColor = { value: modeColors.idle.clone() };
  /** The persona's full accent (its speaking colour), for the custom body's rim; it does not shift with state. */
  const uAccent = { value: modeColors.speaking.clone() };
  const uTime = { value: 0 };
  const sceneDisposables: { dispose: () => void }[] = [pmrem, envTex];

  function holo(intensity = 1, base = 0.14, band = 0.22): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      vertexShader: HOLO_VERT,
      fragmentShader: HOLO_FRAG,
      uniforms: { uColor, uTime, uIntensity: { value: intensity }, uBase: { value: base }, uBand: { value: band } },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
  }

  const glowMats: THREE.MeshBasicMaterial[] = [];
  function glow(opacity: number): THREE.MeshBasicMaterial {
    const m = new THREE.MeshBasicMaterial({
      color: uColor.value.clone(),
      transparent: true,
      opacity,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    sceneDisposables.push(m);
    glowMats.push(m);
    return m;
  }

  function sgeo<T extends THREE.BufferGeometry>(g: T): T {
    sceneDisposables.push(g);
    return g;
  }

  // Lights ---------------------------------------------------------------------------------
  scene.add(new THREE.AmbientLight(hologram.ambient, 0.25));
  // Neutral key light keeps faces natural; the mode colour comes from rim, fill and podium lights.
  const key = new THREE.DirectionalLight(hologram.key, 1.6);
  key.position.set(1.2, 2.6, 2.6);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.left = -1.2;
  key.shadow.camera.right = 1.2;
  key.shadow.camera.top = 2.2;
  key.shadow.camera.bottom = -0.3;
  key.shadow.bias = -0.0005;
  scene.add(key);
  const fill = new THREE.DirectionalLight(uColor.value.clone(), 0.55);
  fill.position.set(-2, 1.4, 2);
  scene.add(fill);
  const rimL = new THREE.SpotLight(uColor.value.clone(), 18, 6, 0.6, 0.6, 1.5);
  rimL.position.set(-1.4, 2.2, -1.8);
  rimL.target.position.set(0, 1.1, 0);
  scene.add(rimL, rimL.target);
  const rimR = new THREE.SpotLight(uColor.value.clone(), 18, 6, 0.6, 0.6, 1.5);
  rimR.position.set(1.4, 2.2, -1.8);
  rimR.target.position.set(0, 1.1, 0);
  scene.add(rimR, rimR.target);
  const holoLight = new THREE.PointLight(uColor.value.clone(), 4, 3, 1.6);
  holoLight.position.set(0, 0.35, 0.4);
  scene.add(holoLight);

  // Environment ----------------------------------------------------------------------------
  const floorMat = new THREE.MeshStandardMaterial({ color: hologram.floor, metalness: 0.5, roughness: 0.5 });
  sceneDisposables.push(floorMat);
  const floor = new THREE.Mesh(sgeo(new THREE.CircleGeometry(12, 64)), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.14;
  floor.receiveShadow = true;
  scene.add(floor);

  const grid = new THREE.GridHelper(16, 48, hologram.grid, hologram.gridMinor);
  grid.position.y = -0.135;
  (grid.material as THREE.Material).transparent = true;
  (grid.material as THREE.Material).opacity = 0.45;
  sceneDisposables.push(grid.geometry, grid.material as THREE.Material);
  scene.add(grid);

  const panelMat = new THREE.MeshStandardMaterial({ color: hologram.wall, metalness: 0.4, roughness: 0.6 });
  sceneDisposables.push(panelMat);
  const panelGeo = sgeo(new THREE.BoxGeometry(1.6, 3.2, 0.06));
  const stripGeo = sgeo(new THREE.PlaneGeometry(1.2, 0.012));
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    const panel = new THREE.Mesh(panelGeo, panelMat);
    panel.position.set(Math.sin(a) * 5.5, 1.45, Math.cos(a) * 5.5);
    panel.lookAt(0, 1.45, 0);
    scene.add(panel);
    const strip = new THREE.Mesh(stripGeo, glow(0.2));
    strip.position.copy(panel.position).multiplyScalar(0.985);
    strip.position.y = 2.6;
    strip.lookAt(0, 2.6, 0);
    scene.add(strip);
  }

  // Podium ---------------------------------------------------------------------------------
  const podium = new THREE.Group();
  scene.add(podium);
  const metal = new THREE.MeshStandardMaterial({ color: hologram.metal, metalness: 0.9, roughness: 0.25 });
  sceneDisposables.push(metal);
  const base = new THREE.Mesh(sgeo(new THREE.CylinderGeometry(0.78, 0.86, 0.14, 96)), metal);
  base.position.y = -0.07;
  base.receiveShadow = true;
  podium.add(base);
  const step = new THREE.Mesh(sgeo(new THREE.CylinderGeometry(0.66, 0.7, 0.05, 96)), metal);
  step.position.y = 0.025;
  step.receiveShadow = true;
  podium.add(step);
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: hologram.glass,
    metalness: 0,
    roughness: 0.04,
    transparent: true,
    opacity: 0.22,
    clearcoat: 1,
    ior: 1.5,
  });
  sceneDisposables.push(glassMat);
  const glass = new THREE.Mesh(sgeo(new THREE.CylinderGeometry(0.6, 0.6, 0.018, 96)), glassMat);
  glass.position.y = 0.06;
  podium.add(glass);

  const rings: THREE.Mesh[] = [];
  for (const [r, w, y] of [
    [0.82, 0.007, 0.0],
    [0.68, 0.005, 0.072],
    [0.5, 0.0035, 0.072],
    [0.32, 0.0035, 0.072],
  ] as const) {
    const ring = new THREE.Mesh(sgeo(new THREE.TorusGeometry(r, w, 8, 160)), glow(0.7));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = y;
    podium.add(ring);
    rings.push(ring);
  }

  function tickRing(radius: number, count: number, y: number): THREE.Group {
    const g = new THREE.Group();
    const tick = sgeo(new THREE.BoxGeometry(0.05, 0.004, 0.012));
    const mat = glow(0.8);
    for (let i = 0; i < count; i++) {
      if (i % 6 === 5) continue;
      const a = (i / count) * Math.PI * 2;
      const m = new THREE.Mesh(tick, mat);
      m.position.set(Math.cos(a) * radius, y, Math.sin(a) * radius);
      m.rotation.y = -a + Math.PI / 2;
      g.add(m);
    }
    podium.add(g);
    return g;
  }
  const tickA = tickRing(0.6, 72, 0.075);
  const tickB = tickRing(0.42, 48, 0.076);

  // Elegant rings orbiting above the podium; they speed up while thinking.
  const orbitRings = [0, 1].map((i) => {
    const m = new THREE.Mesh(sgeo(new THREE.TorusGeometry(0.72 + i * 0.08, 0.003, 6, 160)), glow(0.35));
    m.position.y = 0.18 + i * 0.05;
    scene.add(m);
    return m;
  });

  const beamMat = new THREE.ShaderMaterial({
    uniforms: { uColor, uTime },
    vertexShader: /* glsl */ `
      varying float vY;
      void main() { vY = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uTime; varying float vY;
      void main() {
        float a = (1.0 - vY) * 0.07 * (0.85 + 0.15 * sin(uTime * 3.0 + vY * 12.0));
        gl_FragColor = vec4(uColor, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
  sceneDisposables.push(beamMat);
  const beam = new THREE.Mesh(sgeo(new THREE.CylinderGeometry(0.44, 0.56, 2.1, 64, 1, true)), beamMat);
  beam.position.y = 1.1;
  scene.add(beam);

  // Fine particles -------------------------------------------------------------------------
  const PARTICLES = 700;
  const pPos = new Float32Array(PARTICLES * 3);
  const pSeed = new Float32Array(PARTICLES * 3); // angle, radius, speed
  for (let i = 0; i < PARTICLES; i++) {
    pSeed[i * 3] = Math.random() * Math.PI * 2;
    pSeed[i * 3 + 1] = 0.34 + Math.random() * 0.6;
    pSeed[i * 3 + 2] = 0.4 + Math.random() * 0.9;
    pPos[i * 3 + 1] = Math.random() * 2.2;
  }
  const pGeo = sgeo(new THREE.BufferGeometry());
  const pPosAttr = new THREE.BufferAttribute(pPos, 3);
  pGeo.setAttribute("position", pPosAttr);
  const pMat = new THREE.PointsMaterial({
    color: uColor.value.clone(),
    size: 0.012,
    transparent: true,
    opacity: 0.75,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  sceneDisposables.push(pMat);
  scene.add(new THREE.Points(pGeo, pMat));

  const scanRings = [0, 1].map(() => {
    const m = new THREE.Mesh(sgeo(new THREE.TorusGeometry(0.36, 0.004, 8, 128)), glow(0));
    m.rotation.x = Math.PI / 2;
    scene.add(m);
    return m;
  });

  const waves = [0, 1, 2].map(() => {
    const m = new THREE.Mesh(sgeo(new THREE.RingGeometry(0.97, 1, 128)), glow(0));
    m.rotation.x = -Math.PI / 2;
    m.position.y = -0.12;
    scene.add(m);
    return m;
  });

  // Built-in hologram bust -----------------------------------------------------------------
  // A head-and-shoulders signed distance field, sampled on a grid. Each sample near the surface becomes one
  // small box in an InstancedMesh. Phones and coarse pointers get a coarser grid, so fewer boxes.
  const compact = window.matchMedia("(max-width: 640px), (pointer: coarse)").matches;
  const VOXEL = compact ? 0.026 : 0.018;
  const BUST_Y = 0.6; // the bust floats in the beam above the podium
  const BUST_SCALE = 1.35;
  const NECK_Y = 0.46; // head pivot, in bust space
  const MOUTH: [number, number, number] = [0, 0.512, 0.088];

  // Per-voxel feature, used for brightness and for lip sync / blinking.
  const F_SKIN = 0, F_HAIR = 1, F_EYE = 2, F_MOUTH = 3, F_ACCENT = 4, F_CLOTH = 5;

  const VOXEL_VERT = /* glsl */ `
    attribute vec4 aData;   // feature, seed, height in the bust (0..1), unused
    attribute vec3 aNormal; // outward field normal at the voxel
    uniform float uTime;
    uniform float uMotion;  // 0 with prefers-reduced-motion: every pattern holds still
    uniform vec4 uW;        // weights of idle, listening, thinking, responding
    uniform float uMouth;
    uniform float uLid;
    uniform float uAssemble;
    uniform float uVoxel;
    uniform vec3 uMouthPos;
    varying float vGlow;
    varying float vEdgeBoost;
    varying vec2 vUv;
    varying vec3 vN;
    void main() {
      float feature = aData.x;
      float seed = aData.y;
      float h = aData.z;
      vec3 center = vec3(instanceMatrix[3]);
      float t = uTime * uMotion;

      // Idle: a slow breathing shimmer.
      float idle = 0.8 + 0.12 * sin(t * 1.3 + seed * 6.2832);
      // Listening: rings sweep inward toward the head.
      float r = length(center.xz) + abs(center.y - 0.56) * 0.6;
      float listen = 0.7 + 0.55 * pow(0.5 + 0.5 * sin(r * 60.0 + t * 7.0), 3.0);
      // Thinking: a bright band climbs the bust, with a sparse twinkle.
      float band = exp(-pow((h - fract(t * 0.45 + 0.35)) * 9.0, 2.0));
      float twinkle = step(0.94, fract(seed * 97.0 + floor(t * 6.0) * 0.37));
      float think = 0.55 + 1.2 * band + 0.7 * twinkle;
      // Responding: pulses radiate from the mouth, stronger as the mouth opens on each word.
      float dm = distance(center, uMouthPos);
      float speak = 0.85 + 0.55 * pow(0.5 + 0.5 * sin(dm * 40.0 - t * 11.0), 2.0) + 0.9 * uMouth * exp(-dm * 7.0);
      float glow = uW.x * idle + uW.y * listen + uW.z * think + uW.w * speak;

      float kind = 1.0;
      if (feature < 0.5) kind = 1.0;
      else if (feature < 1.5) kind = 0.62;
      else if (feature < 2.5) kind = 2.3 * clamp(uLid, 0.08, 1.0);
      else if (feature < 3.5) kind = 1.3 + 1.8 * uMouth;
      else if (feature < 4.5) kind = 1.75;
      else kind = 0.82;

      // Brighter where the surface turns away from the viewer: the hologram's rim.
      vec3 nv = normalize(normalMatrix * aNormal);
      float rim = pow(1.0 - abs(nv.z), 2.0);
      glow *= kind * (0.8 + 0.7 * rim);

      vec3 local = position * uVoxel * 0.78;
      if (feature > 2.5 && feature < 3.5) local.y *= 1.0 + uMouth * 1.8 * uMotion;
      float push = uW.w * 0.005 * uMouth + uW.z * 0.002 * sin(t * 23.0 + seed * 50.0);

      // On a body change the boxes drift in from a loose cloud and grow to size.
      float a = clamp(uAssemble * 1.7 - seed * 0.7, 0.0, 1.0);
      a = a * a * (3.0 - 2.0 * a);
      vec3 from = center + aNormal * 0.3 + vec3(0.0, (seed - 0.5) * 0.35, 0.0);
      vec3 pos = mix(from, center + aNormal * push, a) + local * a;

      vGlow = glow * (0.2 + 0.8 * a);
      vEdgeBoost = 0.9 + 0.5 * uW.z * band;
      vUv = uv;
      vN = normalize(normalMatrix * normal);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
    }
  `;

  const VOXEL_FRAG = /* glsl */ `
    uniform vec3 uColor;
    varying float vGlow;
    varying float vEdgeBoost;
    varying vec2 vUv;
    varying vec3 vN;
    void main() {
      vec2 e = abs(vUv - 0.5);
      float edge = smoothstep(0.34, 0.5, max(e.x, e.y));
      float face = 0.55 + 0.45 * abs(vN.z);
      vec3 col = uColor * vGlow * (face * 0.5 + edge * vEdgeBoost);
      gl_FragColor = vec4(col, clamp(vGlow * (0.3 + edge * 0.55), 0.0, 1.0));
    }
  `;

  const len3 = (x: number, y: number, z: number) => Math.sqrt(x * x + y * y + z * z);
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  /** Ellipsoid distance (bound, good enough near the surface). */
  const ell = (x: number, y: number, z: number, c: readonly number[], r: readonly number[]) => {
    const px = (x - c[0]!) / r[0]!, py = (y - c[1]!) / r[1]!, pz = (z - c[2]!) / r[2]!;
    const k0 = len3(px, py, pz);
    const k1 = len3(px / r[0]!, py / r[1]!, pz / r[2]!);
    return k1 === 0 ? -Math.min(r[0]!, r[1]!, r[2]!) : (k0 * (k0 - 1)) / k1;
  };
  const capsule = (x: number, y: number, z: number, a: readonly number[], b: readonly number[], rad: number) => {
    const pax = x - a[0]!, pay = y - a[1]!, paz = z - a[2]!;
    const bax = b[0]! - a[0]!, bay = b[1]! - a[1]!, baz = b[2]! - a[2]!;
    const hh = clamp01((pax * bax + pay * bay + paz * baz) / (bax * bax + bay * bay + baz * baz));
    return len3(pax - bax * hh, pay - bay * hh, paz - baz * hh) - rad;
  };
  const box = (x: number, y: number, z: number, c: readonly number[], hb: readonly number[]) => {
    const qx = Math.abs(x - c[0]!) - hb[0]!, qy = Math.abs(y - c[1]!) - hb[1]!, qz = Math.abs(z - c[2]!) - hb[2]!;
    return len3(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0);
  };
  const smin = (a: number, b: number, k: number) => {
    const hh = clamp01(0.5 + (0.5 * (b - a)) / k);
    return b + (a - b) * hh - k * hh * (1 - hh);
  };

  type Sample = { d: number; part: "head" | "body" | "hair" | "cap" | "brim" };

  /**
   * The four silhouettes. Female bodies have a hair mass (a shoulder-length bob for Business, a high ponytail for
   * Casual); male bodies have none. Business: square shoulders, lapels (and a tie for Male). Casual: rounded
   * shoulders, a hood at the neck (Female) or a crew neck and a backwards cap (Male).
   */
  function bustField(avatar: AvatarConfig) {
    // "custom" without a photo (only while one loads) is a neutral bust between the two builds, with no hair or trims.
    const custom = avatar.style === "custom";
    const male = avatar.gender === "male";
    const casual = avatar.style === "funky";
    const pick = (m: number[], fm: number[]) => (custom ? m.map((v, i) => (v + fm[i]!) / 2) : male ? m : fm);
    const headC = [0, 0.57, 0];
    const headR = pick([0.095, 0.12, 0.106], [0.088, 0.113, 0.1]);
    const jawC = [0, 0.505, 0.012];
    const jawR = pick([0.072, 0.06, 0.08], [0.062, 0.055, 0.072]);
    const neckR = pick([0.05], [0.04])[0]!;
    const torsoR = pick([0.25, 0.26, 0.125], [0.215, 0.25, 0.115]);
    const shX = pick([0.2], [0.165])[0]! - (casual ? 0.01 : 0);
    const shY = casual ? 0.262 : 0.285; // Business shoulders sit higher and squarer
    const shR = pick([0.068], [0.058])[0]! + (casual ? 0.008 : 0);
    const trapR = pick([0.042], [0.035])[0]!;
    const faceCut = [0, 0.53, 0.07];
    const faceCutR = [0.076, 0.11, 0.09];

    return (x: number, y: number, z: number): Sample => {
      const head = smin(
        smin(ell(x, y, z, headC, headR), ell(x, y, z, jawC, jawR), 0.03),
        ell(x, y, z, [0, 0.553, 0.092], [0.014, 0.026, 0.02]),
        0.01,
      );
      const neck = capsule(x, y, z, [0, 0.34, -0.005], [0, 0.5, -0.01], neckR);
      let body = ell(x, y, z, [0, 0.1, 0], torsoR);
      for (const side of [-1, 1]) {
        body = smin(body, len3(x - side * shX, y - shY, z) - shR, casual ? 0.05 : 0.03);
        // The slope from the neck down to each shoulder.
        body = smin(body, capsule(x, y, z, [side * 0.035, 0.4, -0.015], [side * shX * 0.9, shY + 0.02, -0.005], trapR), 0.04);
      }
      if (!male && casual) {
        // A hood bunched round the neck, lower at the front.
        const yy = y - 0.365 + z * 0.35;
        const hood = len3(Math.sqrt(x * x + (z + 0.02) * (z + 0.02)) - 0.105, yy, 0) - 0.032;
        body = smin(body, hood, 0.02);
      }
      body = smin(body, neck, 0.04);
      // The bust ends in a shallow arc across the chest.
      const cut = (0.12 * x * x) / 0.09 - y;
      body = Math.max(body, cut);
      const skin = Math.min(head, Math.max(neck, cut));

      let hair = Infinity;
      if (custom) {
        /* no hair mass */
      } else if (!male && !casual) {
        hair = smin(ell(x, y, z, [0, 0.585, -0.012], [0.097, 0.126, 0.112]), ell(x, y, z, [0, 0.46, -0.035], [0.122, 0.15, 0.095]), 0.03);
        hair = Math.max(hair, -ell(x, y, z, faceCut, faceCutR));
        hair = Math.max(hair, -Math.max(-z, y - 0.5)); // nothing in front of the throat
        hair = Math.max(hair, 0.34 - y); // the bob ends at the shoulders
      } else if (!male && casual) {
        let cap = ell(x, y, z, [0, 0.59, -0.01], [0.093, 0.12, 0.107]);
        cap = Math.max(cap, -ell(x, y, z, faceCut, faceCutR));
        cap = Math.max(cap, 0.53 - y);
        const bun = len3(x, y - 0.69, z + 0.075) - 0.045;
        const tail = capsule(x, y, z, [0, 0.67, -0.11], [0, 0.47, -0.15], 0.032);
        hair = smin(smin(cap, bun, 0.02), tail, 0.02);
      }

      let capDome = Infinity, brim = Infinity;
      if (male && casual) {
        capDome = Math.max(ell(x, y, z, [0, 0.6, 0], [0.099, 0.1, 0.111]), 0.6 - y);
        brim = box(x, y, z, [0, 0.606, -0.15], [0.06, 0.007, 0.05]);
      }

      let best: Sample = { d: Math.min(skin, body), part: skin <= body ? "head" : "body" };
      if (hair < best.d) best = { d: hair, part: "hair" };
      if (capDome < best.d) best = { d: capDome, part: "cap" };
      if (brim < best.d) best = { d: brim, part: "brim" };
      // Skin wins over cloth only where the two meet, so the neck reads as skin.
      if (best.part === "body" && y > 0.36 && Math.hypot(x, z) < neckR + 0.012) best = { d: best.d, part: "head" };
      return best;
    };
  }

  function featureOf(avatar: AvatarConfig, p: Sample["part"], x: number, y: number, z: number): number {
    const male = avatar.gender === "male";
    const casual = avatar.style === "funky";
    if (p === "hair") return F_HAIR;
    if (p === "brim") return F_ACCENT;
    if (p === "cap") return F_CLOTH;
    if (avatar.style === "custom") {
      // Mouth only, for lip sync; no eyes or trims.
      if (p === "head" && z > 0.05 && Math.abs(x) < Math.max(0.026, VOXEL) && Math.abs(y - MOUTH[1]) < Math.max(0.011, VOXEL * 0.6)) return F_MOUTH;
      return p === "head" ? F_SKIN : F_CLOTH;
    }
    if (p === "head") {
      const eyeR = Math.max(0.016, VOXEL * 0.75);
      if (z > 0.055 && Math.hypot(Math.abs(x) - 0.033, y - 0.582) < eyeR) return F_EYE;
      if (z > 0.05 && Math.abs(x) < Math.max(0.026, VOXEL) && Math.abs(y - MOUTH[1]) < Math.max(0.011, VOXEL * 0.6)) return F_MOUTH;
      return F_SKIN;
    }
    // Clothing trims.
    const rn = Math.hypot(x, z);
    if (!casual) {
      if (y > 0.32 && y < 0.4 && rn < 0.085 && z > -0.02) return F_ACCENT; // collar
      const lapel = Math.abs(Math.abs(x) - ((male ? 0.03 : 0.022) + (0.34 - y) * 0.35));
      if (z > 0.04 && y > 0.12 && y < 0.34 && lapel < VOXEL * 0.6) return F_ACCENT;
      if (male && z > 0.05 && Math.abs(x) < Math.max(0.016, VOXEL * 0.55) && y > 0.1 && y < 0.34) return F_ACCENT; // tie
    } else if (male) {
      if (y > 0.325 && rn < 0.09) return F_ACCENT; // crew neck
    } else if (z > 0.05 && y > 0.2 && y < 0.33 && Math.abs(Math.abs(x) - 0.035) < VOXEL * 0.55) {
      return F_ACCENT; // hood drawstrings
    }
    return F_CLOTH;
  }

  function buildFigure(avatar: AvatarConfig): Rig {
    const field = bustField(avatar);
    const owned: { dispose: () => void }[] = [];
    type Vox = { x: number; y: number; z: number; f: number; n: [number, number, number]; seed: number };
    const headVox: Vox[] = [];
    const bodyVox: Vox[] = [];
    const s = VOXEL;
    const shell = s * 1.15;
    const e = s * 0.35;
    // Deterministic per-voxel seed, so a body looks the same every time it is chosen.
    let rnd = 0x9e3779b9;
    const rand = () => ((rnd = (Math.imul(rnd ^ (rnd >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0) / 4294967296);
    for (let x = -Math.round(0.34 / s) * s; x <= 0.34 + 1e-6; x += s) {
      for (let y = s / 2; y <= 0.8; y += s) {
        for (let z = -Math.round(0.24 / s) * s; z <= 0.2 + 1e-6; z += s) {
          const smp = field(x, y, z);
          if (smp.d > 0 || smp.d < -shell) continue;
          const gx = field(x + e, y, z).d - field(x - e, y, z).d;
          const gy = field(x, y + e, z).d - field(x, y - e, z).d;
          const gz = field(x, y, z + e).d - field(x, y, z - e).d;
          const gl = len3(gx, gy, gz) || 1;
          const v: Vox = { x, y, z, f: featureOf(avatar, smp.part, x, y, z), n: [gx / gl, gy / gl, gz / gl], seed: rand() };
          (smp.part !== "body" && (y > NECK_Y || smp.part !== "head") ? headVox : bodyVox).push(v);
        }
      }
    }

    const uniforms = (mouth: [number, number, number]) => ({
      uColor,
      uTime,
      uMotion: { value: reduceMotion ? 0 : 1 },
      uW: shared.uW,
      uMouth: shared.uMouth,
      uLid: shared.uLid,
      uAssemble: shared.uAssemble,
      uVoxel: { value: s },
      uMouthPos: { value: new THREE.Vector3(...mouth) },
    });
    const shared = {
      uW: { value: new THREE.Vector4(1, 0, 0, 0) },
      uMouth: { value: 0 },
      uLid: { value: 1 },
      uAssemble: { value: reduceMotion ? 1 : 0 },
    };

    const makeMesh = (list: Vox[], originY: number, mouth: [number, number, number]) => {
      const g = new THREE.BoxGeometry(1, 1, 1);
      const data = new Float32Array(list.length * 4);
      const normals = new Float32Array(list.length * 3);
      const m = new THREE.ShaderMaterial({
        vertexShader: VOXEL_VERT,
        fragmentShader: VOXEL_FRAG,
        uniforms: uniforms(mouth),
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const mesh = new THREE.InstancedMesh(g, m, list.length);
      const mtx = new THREE.Matrix4();
      list.forEach((v, i) => {
        mtx.makeTranslation(v.x, v.y - originY, v.z);
        mesh.setMatrixAt(i, mtx);
        data.set([v.f, v.seed, v.y / 0.8, 0], i * 4);
        normals.set(v.n, i * 3);
      });
      g.setAttribute("aData", new THREE.InstancedBufferAttribute(data, 4));
      g.setAttribute("aNormal", new THREE.InstancedBufferAttribute(normals, 3));
      mesh.instanceMatrix.needsUpdate = true;
      mesh.frustumCulled = false;
      owned.push(g, m);
      return mesh;
    };

    const root = new THREE.Group();
    root.position.y = BUST_Y;
    root.scale.setScalar(BUST_SCALE);
    root.userData.voxels = headVox.length + bodyVox.length;
    const torso = new THREE.Group();
    root.add(torso);
    torso.add(makeMesh(bodyVox, 0, MOUTH));
    const head = new THREE.Group();
    head.position.y = NECK_Y;
    torso.add(head);
    head.add(makeMesh(headVox, NECK_Y, [MOUTH[0], MOUTH[1] - NECK_Y, MOUTH[2]]));

    const weights = [1, 0, 0, 0];
    const order: HoloMode[] = ["idle", "listening", "thinking", "speaking"];

    return {
      root,
      update(st) {
        // With reduced motion the head holds still; the state still shows through the glow.
        const motion = reduceMotion ? 0 : 1;
        head.rotation.x = ease(head.rotation.x, st.hx * motion, 5, st.dt);
        head.rotation.z = ease(head.rotation.z, st.hz * motion, 4, st.dt);
        head.rotation.y = ease(head.rotation.y, st.yaw, 4, st.dt);
        torso.rotation.y = ease(torso.rotation.y, st.yaw * 0.2, 2, st.dt);
        const breathe = Math.sin(st.t * 1.6) * motion;
        torso.scale.set(1 + breathe * 0.006, 1 + breathe * 0.004, 1 + breathe * 0.008);
        root.position.y = BUST_Y + Math.sin(st.t * 0.9) * 0.018 * motion;
        order.forEach((m, i) => (weights[i] = ease(weights[i]!, m === st.mode ? 1 : 0, 4, st.dt)));
        shared.uW.value.set(weights[0]!, weights[1]!, weights[2]!, weights[3]!);
        shared.uMouth.value = st.mouthOpen;
        shared.uLid.value = st.lid;
        shared.uAssemble.value = Math.min(1, shared.uAssemble.value + st.dt / 0.8);
      },
      dispose() {
        for (const d of owned) d.dispose();
      },
    };
  }

  // Custom body: a front-view voxel relief of the user's photo ---------------------------------
  // One box per kept cell of the photo's centre square, in the photo's own colours. Brightness gives depth
  // (brighter sits forward); the background was removed when the photo was read (lib/customBody.ts), so the
  // boxes follow the person's outline. Each row is rounded like a slice through a bust, following the outline,
  // so head and shoulders have volume. The persona's accent is only a faint glow behind the outer silhouette,
  // carrying the state glows; every box keeps the photo's colour. While responding or while Speak plays, the
  // boxes where the mouth sits open and close with the lip-sync value.
  const RELIEF_CAP = compact ? 1000 : 2500;
  const RELIEF_SIDE = 0.74; // width and height of the square, in bust space
  const RELIEF_BOTTOM = 0.03;
  const RELIEF_TONE = 0.03; // brightest cell sits this far in front of the darkest, on top of the bust's rounding
  const RELIEF_ROUND = 0.11; // most a row's middle stands in front of its edges
  const RELIEF_OVERLAP = 1.3; // boxes are wider than their cell, so the person reads as one surface

  const RELIEF_VERT = /* glsl */ `
    attribute vec3 aColor;  // the photo's colour, 0..1
    attribute vec4 aInfo;   // rim (0/1), seed, height in the square (0..1), unused
    attribute vec2 aMouth;  // mouth weight (0..1), position across the mouth (-1 top lip .. 1 bottom lip)
    uniform float uTime;
    uniform float uMotion;
    uniform vec4 uW;
    uniform float uMouth;
    uniform float uAssemble;
    uniform float uPitch;
    uniform float uHalo;    // 1 for the halo pass: flat boxes behind the rim
    varying vec3 vColor;
    varying float vRim;
    varying float vGlow;
    varying float vShade;
    varying float vMouthDark;
    varying float vA;
    varying float vFacing;
    void main() {
      vec3 center = vec3(instanceMatrix[3]);
      // How squarely the relief faces the camera: the flat glow behind it fades when seen edge-on.
      vFacing = abs(normalize((modelViewMatrix * vec4(0.0, 0.0, 1.0, 0.0)).xyz).z);
      vec3 local = mat3(instanceMatrix) * position;
      float t = uTime * uMotion;
      float seed = aInfo.y;
      float h = aInfo.z;

      float idle = 0.85 + 0.15 * sin(t * 1.3 + seed * 6.2832);
      float listen = 0.75 + 0.7 * pow(0.5 + 0.5 * sin(length(center.xy - vec2(0.0, 0.55)) * 50.0 - t * 6.0), 3.0);
      float band = exp(-pow((h - fract(t * 0.45 + 0.35)) * 9.0, 2.0));
      float think = 0.6 + 1.4 * band;
      float speak = 1.0 + 0.3 * sin(t * 9.0) + 0.8 * uMouth;
      vGlow = uW.x * idle + uW.y * listen + uW.z * think + uW.w * speak;

      // The mouth: lips part (top up, bottom down) and the middle sinks back and darkens.
      float open = aMouth.x * uMouth;
      center.y -= aMouth.y * open * uPitch * 3.0 * uMotion;
      center.z -= (1.0 - abs(aMouth.y)) * open * uPitch * 2.5 * uMotion;
      vMouthDark = (1.0 - 0.6 * abs(aMouth.y)) * open;

      // On a body change the boxes drift in from in front and grow to size.
      float a = clamp(uAssemble * 1.7 - seed * 0.7, 0.0, 1.0);
      a = a * a * (3.0 - 2.0 * a);
      vec3 from = center + vec3(0.0, (seed - 0.5) * 0.3, 0.35);
      vec3 pos = mix(from, center, a) + local * a;

      vColor = min(aColor, vec3(0.94)); // a highlight stays its own colour, never pure white
      vRim = aInfo.x;
      vA = a;
      // Front faces at full colour, sides a little darker: never above 1, so colours cannot wash out.
      vShade = 0.66 + 0.34 * max(0.0, normal.z);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
    }
  `;

  const RELIEF_FRAG = /* glsl */ `
    uniform vec3 uAccent;
    uniform float uHalo;
    varying vec3 vColor;
    varying float vRim;
    varying float vGlow;
    varying float vShade;
    varying float vMouthDark;
    varying float vA;
    varying float vFacing;
    void main() {
      vec3 rim = uAccent * clamp(0.7 + 0.3 * vGlow, 0.0, 1.0);
      if (uHalo > 0.5) {
        gl_FragColor = vec4(rim * 0.3 * vA * vFacing * vFacing, 1.0);
        return;
      }
      // The open mouth shows as a dark gap; nothing else changes the photo's colour.
      vec3 photo = mix(vColor * vShade, vec3(0.12, 0.03, 0.03), 0.85 * clamp(vMouthDark * 1.4, 0.0, 1.0));
      gl_FragColor = vec4(clamp(photo, 0.0, 0.94), 1.0);
    }
  `;

  /** Averages the photo into an n×n grid of cells; a cell is kept when most of its pixels are the subject. */
  function reliefCells(p: Portrait, n: number) {
    const cells: { i: number; j: number; r: number; g: number; b: number; lum: number }[] = [];
    const kept = new Uint8Array(n * n);
    for (let j = 0; j < n; j++) {
      const y0 = Math.floor((j * p.size) / n), y1 = Math.max(y0 + 1, Math.floor(((j + 1) * p.size) / n));
      for (let i = 0; i < n; i++) {
        const x0 = Math.floor((i * p.size) / n), x1 = Math.max(x0 + 1, Math.floor(((i + 1) * p.size) / n));
        let r = 0, g = 0, b = 0, l = 0, k = 0, all = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const q = y * p.size + x;
            all++;
            if (!p.keep[q]) continue;
            k++;
            r += p.rgb[q * 3]!;
            g += p.rgb[q * 3 + 1]!;
            b += p.rgb[q * 3 + 2]!;
            l += p.lum[q]!;
          }
        }
        if (k * 2 < all) continue;
        kept[j * n + i] = 1;
        cells.push({ i, j, r: r / k / 255, g: g / k / 255, b: b / k / 255, lum: l / k });
      }
    }
    // The rim is the outer silhouette only: a kept cell next to a dropped one, or on the edge of the square.
    const isRim = (c: { i: number; j: number }) =>
      c.i === 0 || c.j === 0 || c.i === n - 1 || c.j === n - 1 ||
      !kept[c.j * n + c.i - 1] || !kept[c.j * n + c.i + 1] || !kept[(c.j - 1) * n + c.i] || !kept[(c.j + 1) * n + c.i];
    const rims = cells.map(isRim);
    return { cells, rims, kept, rimCount: rims.filter(Boolean).length };
  }

  /**
   * Where the mouth sits, from the silhouette alone: the head is the top of the outline down to the narrowest
   * row (the neck) before the shoulders widen, and the mouth is centred about five sixths of the way down it.
   */
  function findMouth(kept: Uint8Array, n: number) {
    const width = new Array<number>(n).fill(0);
    const mid = new Array<number>(n).fill(n / 2);
    for (let j = 0; j < n; j++) {
      let count = 0, sum = 0;
      for (let i = 0; i < n; i++) if (kept[j * n + i]) { count++; sum += i; }
      width[j] = count;
      if (count) mid[j] = sum / count;
    }
    const top = width.findIndex((w) => w > 0);
    let bottom = n - 1;
    while (bottom > top && !width[bottom]) bottom--;
    const height = Math.max(1, bottom - top + 1);
    // Widest row in the top third is the head's width; the neck is the narrowest row after it.
    let headRow = top;
    for (let j = top; j < top + height * 0.35; j++) if (width[j]! > width[headRow]!) headRow = j;
    const headWidth = Math.max(1, width[headRow]!);
    let neck = -1;
    for (let j = headRow + 1; j < top + height * 0.75; j++) {
      if (width[j]! > headWidth * 1.35) break; // the shoulders have started
      if (neck < 0 || width[j]! < width[neck]!) neck = j;
    }
    const headBottom = neck > headRow ? neck : top + height * 0.42;
    const headHeight = Math.max(2, headBottom - top);
    const y = top + headHeight * 0.83;
    return { x: mid[Math.round(y)] ?? n / 2, y, rx: Math.max(1.5, headWidth * 0.2), ry: Math.max(1, headHeight * 0.09) };
  }

  /** Read-only test marker: how many separate pieces the drawn person has, and how many enclosed holes. */
  function maskShape(kept: Uint8Array, n: number) {
    const seen = new Uint8Array(n * n);
    const flood = (start: number, want: number) => {
      const stack = [start];
      seen[start] = 1;
      let touchesEdge = false;
      while (stack.length) {
        const i = stack.pop()!;
        const x = i % n, y = (i - x) / n;
        if (x === 0 || y === 0 || x === n - 1 || y === n - 1) touchesEdge = true;
        for (const j of [x > 0 ? i - 1 : -1, x < n - 1 ? i + 1 : -1, y > 0 ? i - n : -1, y < n - 1 ? i + n : -1]) {
          if (j >= 0 && !seen[j] && kept[j] === want) {
            seen[j] = 1;
            stack.push(j);
          }
        }
      }
      return touchesEdge;
    };
    let parts = 0, holes = 0;
    for (let i = 0; i < n * n; i++) {
      if (seen[i]) continue;
      if (kept[i]) {
        parts++;
        flood(i, 1);
      } else if (!flood(i, 0)) holes++;
    }
    return { parts, holes };
  }

  function buildPhotoRelief(portrait: Portrait): Rig {
    // The finest grid whose boxes (cells plus halo boxes on the rim) fit the budget.
    let n = 128;
    let grid = reliefCells(portrait, n);
    while (n > 16 && grid.cells.length + grid.rimCount > RELIEF_CAP) {
      n -= 2;
      grid = reliefCells(portrait, n);
    }
    const { cells, rims } = grid;
    const pitch = RELIEF_SIDE / n;
    const mouth = findMouth(grid.kept, n);

    // Depth from brightness, stretched over the subject's own range so dim and bright photos both get relief.
    const sorted = cells.map((c) => c.lum).sort((a, b) => a - b);
    const lo = sorted[Math.floor(sorted.length * 0.05)] ?? 0;
    const hi = sorted[Math.floor(sorted.length * 0.95)] ?? 1;
    const span = Math.max(0.05, hi - lo);

    const owned: { dispose: () => void }[] = [];
    const shared = {
      uW: { value: new THREE.Vector4(1, 0, 0, 0) },
      uMouth: { value: 0 },
      uAssemble: { value: reduceMotion ? 1 : 0 },
    };
    const material = (halo: boolean) => {
      const m = new THREE.ShaderMaterial({
        vertexShader: RELIEF_VERT,
        fragmentShader: RELIEF_FRAG,
        uniforms: {
          uAccent,
          uTime,
          uMotion: { value: reduceMotion ? 0 : 1 },
          uW: shared.uW,
          uMouth: shared.uMouth,
          uAssemble: shared.uAssemble,
          uPitch: { value: pitch },
          uHalo: { value: halo ? 1 : 0 },
        },
        // Both are drawn after the beam and particles. The face uses normal blending, so the scene's additive
        // light cannot brighten the photo's colours.
        transparent: true,
        depthWrite: !halo,
        blending: halo ? THREE.AdditiveBlending : THREE.NormalBlending,
      });
      owned.push(m);
      return m;
    };

    let rnd = 0x51ed270b;
    const rand = () => ((rnd = (Math.imul(rnd ^ (rnd >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0) / 4294967296);
    // Each row's span of the outline, so the rounding follows the head, neck and shoulders.
    const rowL = new Array<number>(n).fill(n), rowR = new Array<number>(n).fill(-1);
    for (const c of cells) {
      rowL[c.j] = Math.min(rowL[c.j]!, c.i);
      rowR[c.j] = Math.max(rowR[c.j]!, c.i);
    }
    const placed = cells.map((c, k) => {
      const x = (c.i + 0.5) * pitch - RELIEF_SIDE / 2;
      const y = RELIEF_BOTTOM + RELIEF_SIDE - (c.j + 0.5) * pitch;
      const t = Math.min(1, Math.max(0, (c.lum - lo) / span));
      const mid = (rowL[c.j]! + rowR[c.j]!) / 2;
      const half = Math.max(0.5, (rowR[c.j]! - rowL[c.j]!) / 2 + 0.5);
      const u = Math.min(1, Math.abs(c.i - mid) / half);
      // Rounder for a wide row, as a real chest is deeper than a neck, up to RELIEF_ROUND.
      const round = Math.min(RELIEF_ROUND, half * pitch * 0.75) * Math.sqrt(1 - u * u);
      const back = -0.04;
      const front = back + 0.015 + round + t * RELIEF_TONE;
      const dx = (c.i - mouth.x) / mouth.rx, dy = (c.j - mouth.y) / mouth.ry;
      const m = Math.max(0, 1 - (dx * dx + dy * dy));
      return {
        c, x, y, z: (front + back) / 2,
        depth: Math.max(pitch * 0.6, front - back),
        rim: rims[k]!,
        seed: rand(),
        mouth: [m * m * (3 - 2 * m), Math.max(-1, Math.min(1, dy))] as [number, number],
      };
    });

    const makeMesh = (list: typeof placed, halo: boolean) => {
      const g = new THREE.BoxGeometry(1, 1, 1);
      const colors = new Float32Array(list.length * 3);
      const info = new Float32Array(list.length * 4);
      const mouths = new Float32Array(list.length * 2);
      const mesh = new THREE.InstancedMesh(g, material(halo), list.length);
      const mtx = new THREE.Matrix4();
      const pos = new THREE.Vector3();
      const scale = new THREE.Vector3();
      const quat = new THREE.Quaternion();
      list.forEach((v, i) => {
        if (halo) {
          // Flat and behind the relief, so it only shows around the outline.
          pos.set(v.x, v.y, -0.06);
          scale.set(pitch * 2.6, pitch * 2.6, pitch * 0.3);
        } else {
          pos.set(v.x, v.y, v.z);
          scale.set(pitch * RELIEF_OVERLAP, pitch * RELIEF_OVERLAP, v.depth);
        }
        mesh.setMatrixAt(i, mtx.compose(pos, quat, scale));
        colors.set([v.c.r, v.c.g, v.c.b], i * 3);
        info.set([v.rim ? 1 : 0, v.seed, (v.y - RELIEF_BOTTOM) / RELIEF_SIDE, 0], i * 4);
        mouths.set(halo ? [0, 0] : v.mouth, i * 2);
      });
      g.setAttribute("aColor", new THREE.InstancedBufferAttribute(colors, 3));
      g.setAttribute("aInfo", new THREE.InstancedBufferAttribute(info, 4));
      g.setAttribute("aMouth", new THREE.InstancedBufferAttribute(mouths, 2));
      mesh.instanceMatrix.needsUpdate = true;
      mesh.frustumCulled = false;
      mesh.renderOrder = halo ? 9 : 10;
      owned.push(g);
      return mesh;
    };

    const root = new THREE.Group();
    root.position.y = BUST_Y;
    root.scale.setScalar(BUST_SCALE);
    const body = new THREE.Group();
    root.add(body);
    const haloBoxes = placed.filter((v) => v.rim);
    body.add(makeMesh(haloBoxes, true));
    body.add(makeMesh(placed, false));
    root.userData.voxels = placed.length + haloBoxes.length;
    root.userData.grid = n;
    root.userData.mouthCells = placed.filter((v) => v.mouth[0] > 0.05).length;
    Object.assign(root.userData, maskShape(grid.kept, n));

    const weights = [1, 0, 0, 0];
    const order: HoloMode[] = ["idle", "listening", "thinking", "speaking"];
    return {
      root,
      update(st) {
        const motion = reduceMotion ? 0 : 1;
        // A relief reads only from the front, so it turns a little toward the viewer instead of fully.
        body.rotation.y = ease(body.rotation.y, st.yaw * 0.35, 3, st.dt);
        body.rotation.z = ease(body.rotation.z, st.hz * 0.4 * motion, 3, st.dt);
        root.position.y = BUST_Y + Math.sin(st.t * 0.9) * 0.018 * motion;
        order.forEach((m, i) => (weights[i] = ease(weights[i]!, m === st.mode ? 1 : 0, 4, st.dt)));
        shared.uW.value.set(weights[0]!, weights[1]!, weights[2]!, weights[3]!);
        // mouthOpen is 0 outside responding, so the mouth rests when the state returns to idle.
        shared.uMouth.value = st.mouthOpen;
        shared.uAssemble.value = Math.min(1, shared.uAssemble.value + st.dt / 0.8);
      },
      dispose() {
        for (const d of owned) d.dispose();
      },
    };
  }

  // Photorealistic model -------------------------------------------------------------------
  type Morph = { mesh: THREE.Mesh; index: number };

  function buildModelRig(gltf: { scene: THREE.Object3D; animations: THREE.AnimationClip[] }): Rig {
    const root = gltf.scene;
    const owned: { dispose: () => void }[] = [];
    const box = new THREE.Box3().setFromObject(root);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const scale = 1.72 / (size.y || 1);
    root.scale.setScalar(scale);
    root.position.set(-center.x * scale, 0.075 - box.min.y * scale, -center.z * scale);

    const jaw: Morph[] = [];
    const visemes: Morph[] = [];
    const blink: Morph[] = [];
    const smile: Morph[] = [];
    let headBone: THREE.Object3D | null = null;
    let neckBone: THREE.Object3D | null = null;
    const meshes: THREE.Mesh[] = [];

    root.traverse((o) => {
      if (!headBone && /(^|[:_])head$/i.test(o.name)) headBone = o;
      if (!neckBone && /(^|[:_])neck$/i.test(o.name)) neckBone = o;
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) meshes.push(mesh);
    });

    // Faint holographic rim over the real materials: the face and body stay photographic.
    const overlay = holo(0.45, 0.0, 0.05);
    owned.push(overlay);
    for (const mesh of meshes) {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      const dict = mesh.morphTargetDictionary;
      if (dict) {
        for (const [name, index] of Object.entries(dict)) {
          if (/^(jawopen|mouthopen)$/i.test(name)) jaw.push({ mesh, index });
          else if (/^viseme_(aa|e|i|o|u|oh|ou)$/i.test(name)) visemes.push({ mesh, index });
          else if (/^eyeblink(_?(left|right|l|r))?$/i.test(name)) blink.push({ mesh, index });
          else if (/^mouthsmile(_?(left|right|l|r))?$/i.test(name)) smile.push({ mesh, index });
        }
      }
      const skinned = mesh as THREE.SkinnedMesh;
      let layer: THREE.Mesh;
      if (skinned.isSkinnedMesh) {
        const s = new THREE.SkinnedMesh(mesh.geometry, overlay);
        s.bind(skinned.skeleton, skinned.bindMatrix);
        layer = s;
      } else {
        layer = new THREE.Mesh(mesh.geometry, overlay);
      }
      if (mesh.morphTargetInfluences) {
        // Same array object, so the overlay follows every facial expression.
        layer.morphTargetInfluences = mesh.morphTargetInfluences;
        layer.morphTargetDictionary = mesh.morphTargetDictionary;
      }
      layer.position.copy(mesh.position);
      layer.quaternion.copy(mesh.quaternion);
      layer.scale.copy(mesh.scale);
      layer.renderOrder = 2;
      layer.frustumCulled = false;
      mesh.parent?.add(layer);
    }

    // Body language comes from the model's own clips when it has them.
    const mixer = new THREE.AnimationMixer(root);
    const clip = (re: RegExp) => gltf.animations.find((c) => re.test(c.name));
    const idleClip = clip(/idle|breath|stand/i) ?? gltf.animations[0];
    const clips: Partial<Record<HoloMode, THREE.AnimationClip>> = {
      idle: idleClip,
      listening: clip(/listen/i) ?? idleClip,
      thinking: clip(/think|ponder/i) ?? idleClip,
      speaking: clip(/talk|speak|explain|gesture/i) ?? idleClip,
    };
    const headAnimated = Boolean(
      headBone &&
        gltf.animations.some((c) => c.tracks.some((tr) => tr.name.startsWith(`${(headBone as THREE.Object3D).name}.`))),
    );
    const headRest = (headBone as THREE.Object3D | null)?.quaternion.clone() ?? new THREE.Quaternion();
    let active: THREE.AnimationAction | null = null;
    let activeMode: HoloMode | null = null;
    const offset = new THREE.Quaternion();
    const euler = new THREE.Euler();
    let yaw = 0, hx = 0, hz = 0;

    const setMorph = (list: Morph[], v: number) => {
      for (const { mesh, index } of list) if (mesh.morphTargetInfluences) mesh.morphTargetInfluences[index] = v;
    };

    return {
      root,
      update(s) {
        if (s.mode !== activeMode) {
          activeMode = s.mode;
          const next = clips[s.mode];
          if (next) {
            const action = mixer.clipAction(next);
            if (action !== active) {
              action.reset().fadeIn(0.5).play();
              active?.fadeOut(0.5);
              active = action;
            }
          }
        }
        mixer.update(s.dt);

        // Eye contact and thoughtful / nodding head motion layered on top of the clip.
        yaw = ease(yaw, s.yaw * 0.85, 4, s.dt);
        hx = ease(hx, s.hx, 5, s.dt);
        hz = ease(hz, s.hz, 4, s.dt);
        const hb = headBone as THREE.Object3D | null;
        if (hb) {
          offset.setFromEuler(euler.set(hx, yaw, hz));
          if (!headAnimated) hb.quaternion.copy(headRest);
          hb.quaternion.multiply(offset);
        }

        // Lip sync: jaw plus cycling vowel shapes for natural articulation.
        setMorph(jaw, s.mouthOpen * 0.7);
        if (visemes.length) {
          const shapes = new Set(visemes.map((v) => v.index));
          const n = shapes.size;
          const pick = Math.floor(s.t * 9) % Math.max(1, n);
          let i = 0;
          for (const idx of shapes) {
            const on = i === pick ? s.mouthOpen : 0;
            for (const v of visemes) if (v.index === idx) setMorph([v], on * 0.8);
            i++;
          }
        }
        setMorph(blink, 1 - Math.min(1, s.lid));
        setMorph(smile, s.smiling ? 0.3 : 0.05);
      },
      dispose() {
        mixer.stopAllAction();
        for (const d of owned) d.dispose();
        root.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          m.geometry.dispose();
          const mats = Array.isArray(m.material) ? m.material : [m.material];
          for (const mt of mats) {
            if (mt === overlay) continue;
            for (const v of Object.values(mt)) if (v instanceof THREE.Texture) v.dispose();
            mt.dispose();
          }
        });
      },
    };
  }

  // Avatar switching -----------------------------------------------------------------------
  let rig: Rig | null = null;
  let loadToken = 0;
  const loader = new GLTFLoader();

  function mount(next: Rig) {
    if (rig) {
      scene.remove(rig.root);
      rig.dispose();
    }
    rig = next;
    scene.add(next.root);
  }

  function setAvatar(avatar: AvatarConfig, portrait?: Portrait | null) {
    const token = ++loadToken;
    mount(avatar.style === "custom" && portrait ? buildPhotoRelief(portrait) : buildFigure(avatar));
    // Read-only markers for tests and debugging: which body is drawn and from how many boxes.
    renderer.domElement.dataset.avatar = avatar.id;
    renderer.domElement.dataset.voxels = String(rig?.root.userData.voxels ?? 0);
    renderer.domElement.dataset.grid = String(rig?.root.userData.grid ?? "");
    renderer.domElement.dataset.mouth = String(rig?.root.userData.mouthCells ?? "");
    renderer.domElement.dataset.parts = String(rig?.root.userData.parts ?? "");
    renderer.domElement.dataset.holes = String(rig?.root.userData.holes ?? "");
    onAvatarStatus?.({ id: avatar.id, kind: "builtin" });
    if (!avatar.modelUrl) return; // the custom body never loads a model
    fetch(avatar.modelUrl, { method: "HEAD" })
      .then((r) => {
        const type = r.headers.get("content-type") ?? "";
        if (!r.ok || /text\/html/i.test(type) || token !== loadToken || disposed) return;
        loader.load(
          avatar.modelUrl,
          (gltf) => {
            if (token !== loadToken || disposed) return;
            mount(buildModelRig(gltf));
            onAvatarStatus?.({ id: avatar.id, kind: "model" });
          },
          undefined,
          () => {
            /* broken file: keep the built-in figure */
          },
        );
      })
      .catch(() => {
        /* offline or missing: keep the built-in figure */
      });
  }

  // State ----------------------------------------------------------------------------------
  let mode: HoloMode = "idle";
  let modeSince = 0;
  let wordPulse = 0;
  let mouthOpen = 0;
  let nextBlink = 2;
  let blinkT = -1;
  let viewTarget: number | null = null;
  let disposed = false;
  const clock = new THREE.Clock();
  const tmp = new THREE.Vector3();
  const targetColor = modeColors.idle.clone();

  function ease(cur: number, target: number, k: number, dt: number) {
    return cur + (target - cur) * (1 - Math.exp(-k * dt));
  }

  // Render loop ----------------------------------------------------------------------------
  function frame() {
    if (disposed) return;
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.elapsedTime;
    uTime.value = t;
    const since = t - modeSince;

    // Smooth colour transition between states.
    uColor.value.lerp(targetColor, 1 - Math.exp(-3.5 * dt));
    for (const m of glowMats) m.color.copy(uColor.value);
    pMat.color.copy(uColor.value);
    holoLight.color.copy(uColor.value);
    fill.color.copy(uColor.value);
    rimL.color.copy(uColor.value);
    rimR.color.copy(uColor.value);
    const lit = mode === "thinking" ? 1.15 + Math.sin(t * 4) * 0.1 : mode === "speaking" ? 1.2 : 0.85;
    rimL.intensity = rimR.intensity = 18 * lit;
    holoLight.intensity = 4 * lit;

    if (viewTarget !== null) {
      const offset = tmp.copy(camera.position).sub(controls.target);
      const cur = Math.atan2(offset.x, offset.z);
      let delta = viewTarget - cur;
      delta = Math.atan2(Math.sin(delta), Math.cos(delta));
      if (Math.abs(delta) < 0.005) viewTarget = null;
      else {
        offset.applyAxisAngle(THREE.Object3D.DEFAULT_UP, delta * (1 - Math.exp(-5 * dt)));
        camera.position.copy(controls.target).add(offset);
      }
    }
    controls.update();

    const spin = mode === "thinking" ? 1.8 : mode === "speaking" ? 0.9 : 0.4;
    tickA.rotation.y += dt * 0.35 * spin;
    tickB.rotation.y -= dt * 0.55 * spin;
    orbitRings.forEach((r, i) => {
      r.rotation.x = Math.PI / 2 + Math.sin(t * 0.6 + i) * 0.12;
      r.rotation.z += dt * (i ? -0.3 : 0.4) * spin;
      (r.material as THREE.MeshBasicMaterial).opacity = ease(
        (r.material as THREE.MeshBasicMaterial).opacity,
        mode === "thinking" ? 0.75 : 0.3,
        3,
        dt,
      );
    });
    rings.forEach((r, i) => {
      (r.material as THREE.MeshBasicMaterial).opacity = 0.5 + 0.3 * Math.sin(t * (1.5 + i * 0.7) + i);
    });

    const pSpeed = reduceMotion ? 0.2 : mode === "thinking" ? 2.2 : mode === "speaking" ? 1.1 : 0.5;
    const pull = mode === "thinking" ? 0.8 : 1;
    for (let i = 0; i < PARTICLES; i++) {
      const s = pSeed[i * 3 + 2]!;
      const angle = pSeed[i * 3]! + dt * 0.35 * s * pSpeed;
      pSeed[i * 3] = angle;
      let y = pPos[i * 3 + 1]! + dt * 0.12 * s * pSpeed;
      if (y > 2.3) y = 0.05;
      const r = pSeed[i * 3 + 1]! * pull * (1 - y * 0.12);
      pPos[i * 3] = Math.cos(angle) * r;
      pPos[i * 3 + 1] = y;
      pPos[i * 3 + 2] = Math.sin(angle) * r;
    }
    pPosAttr.needsUpdate = true;

    scanRings.forEach((ring, i) => {
      const m = ring.material as THREE.MeshBasicMaterial;
      m.opacity = ease(m.opacity, mode === "thinking" ? 0.6 : 0, 6, dt);
      const p = (Math.sin(t * 1.2 + i * Math.PI) + 1) / 2;
      ring.position.y = 0.15 + p * 1.65;
      ring.scale.setScalar(Math.max(0.55, 1 - Math.abs(ring.position.y - 1.2) * 0.22));
    });

    waves.forEach((w, i) => {
      const p = (t * 0.6 + i / waves.length) % 1;
      w.scale.setScalar(0.8 + p * 2.6);
      const m = w.material as THREE.MeshBasicMaterial;
      m.opacity = ease(m.opacity, mode === "speaking" ? (1 - p) * 0.5 : 0, 8, dt);
    });

    // Eye contact within a natural range; looks ahead when viewed from behind.
    const camAngle = Math.atan2(camera.position.x, camera.position.z);
    const facingAway = Math.abs(camAngle) > 1.9;
    const yaw = facingAway ? 0 : THREE.MathUtils.clamp(camAngle, -0.75, 0.75);

    let hx = 0, hz = 0;
    if (mode === "thinking") {
      hx = -0.12 + 0.03 * Math.sin(t * 1.3);
      hz = 0.12 + 0.03 * Math.sin(t * 0.8);
    } else if (mode === "speaking") {
      hx = 0.045 * Math.sin(t * 3.4) + 0.025 * Math.sin(t * 7.1);
      hz = 0.035 * Math.sin(t * 1.2);
    } else if (mode === "listening") {
      hz = -0.09;
      hx = 0.04;
    } else {
      hx = 0.02 * Math.sin(t * 0.7);
      hz = 0.02 * Math.sin(t * 0.5);
    }

    wordPulse = Math.max(0, wordPulse - dt * 5);
    let mouthTarget = 0;
    if (mode === "speaking") {
      const syllable = Math.abs(Math.sin(t * 13.5)) * (0.55 + 0.45 * Math.sin(t * 4.7));
      mouthTarget = Math.min(1, 0.12 + syllable * 0.55 + wordPulse * 0.6);
    }
    mouthOpen = ease(mouthOpen, mouthTarget, 22, dt);
    const smiling = mode === "idle" || mode === "listening" || (mode === "speaking" && since < 0.8);

    if (t > nextBlink && blinkT < 0) blinkT = 0;
    let lid = 1;
    if (blinkT >= 0) {
      blinkT += dt;
      lid = Math.abs(1 - blinkT / 0.08);
      if (blinkT > 0.16) {
        blinkT = -1;
        nextBlink = t + 2 + Math.random() * 3.5;
        lid = 1;
      }
    }

    rig?.update({ t, dt, mode, since, yaw, hx, hz, mouthOpen, lid, smiling });

    renderer.render(scene, camera);
    raf = requestAnimationFrame(frame);
  }

  function resize() {
    const w = container.clientWidth || 1;
    const h = container.clientHeight || 1;
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    camera.aspect = w / h;
    camera.fov = w / h < 0.8 ? 40 : 32;
    camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  resize();

  let raf = requestAnimationFrame(frame);

  return {
    setMode(next) {
      if (next === mode) return;
      mode = next;
      modeSince = clock.elapsedTime;
      targetColor.copy(modeColors[next]);
    },
    setPalette(states) {
      modeColors = toColors(states);
      targetColor.copy(modeColors[mode]);
      uAccent.value.copy(modeColors.speaking);
    },
    setAvatar,
    pulseWord() {
      wordPulse = 1;
    },
    viewFrom(angle) {
      controls.autoRotate = false;
      viewTarget = angle;
    },
    setAutoRotate(on) {
      controls.autoRotate = on && !reduceMotion;
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.dispose();
      if (rig) {
        scene.remove(rig.root);
        rig.dispose();
      }
      for (const d of sceneDisposables) d.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
