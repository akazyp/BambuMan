import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Grid3x3, RotateCcw, Box } from 'lucide-react';
import type { FilamentFinish, ThreeMfPreviewData } from '@shared/types';
import { IconButton, Segmented } from './ui';

export interface ThreeMfSlotAppearance {
  slotIndex: number;
  label: string;
  originalHex: string;
  remappedHex?: string;
  finish?: FilamentFinish;
}

export interface ThreeMfViewerProps {
  preview: ThreeMfPreviewData;
  slotAppearances: ThreeMfSlotAppearance[];
  fileName: string;
  onUnavailable?: () => void;
}

type ViewMode = 'remapped' | 'original';

interface FinishMaterialProps {
  roughness: number;
  metalness: number;
  transparent: boolean;
  opacity: number;
}

function getFinishMaterialProps(finish?: FilamentFinish): FinishMaterialProps {
  switch (finish) {
    case 'matte':
    case 'wood':
    case 'marble':
      return { roughness: 0.85, metalness: 0.02, transparent: false, opacity: 1 };
    case 'silk':
      return { roughness: 0.25, metalness: 0.35, transparent: false, opacity: 1 };
    case 'metallic':
    case 'sparkle':
      return { roughness: 0.3, metalness: 0.6, transparent: false, opacity: 1 };
    case 'translucent':
      return { roughness: 0.2, metalness: 0.05, transparent: true, opacity: 0.78 };
    case 'cf':
    case 'gf':
      return { roughness: 0.72, metalness: 0.14, transparent: false, opacity: 1 };
    default:
      return { roughness: 0.42, metalness: 0.06, transparent: false, opacity: 1 };
  }
}

export const ThreeMfViewer: React.FC<ThreeMfViewerProps> = ({
  preview,
  slotAppearances,
  fileName,
  onUnavailable,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('remapped');
  const [showGrid, setShowGrid] = useState(true);
  const [wireframe, setWireframe] = useState(false);

  const materialsRef = useRef<Map<number, THREE.MeshStandardMaterial>>(new Map());
  const gridRef = useRef<THREE.GridHelper | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const initialViewRef = useRef<{
    position: THREE.Vector3;
    target: THREE.Vector3;
  } | null>(null);
  const scheduleRenderRef = useRef<(() => void) | null>(null);

  // Build scene and geometries once per preview payload
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'default' });
    } catch {
      onUnavailable?.();
      return;
    }
    const lost = (event: Event) => {
      event.preventDefault();
      onUnavailable?.();
    };
    renderer.domElement.addEventListener('webglcontextlost', lost);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();

    const camera = new THREE.PerspectiveCamera(38, width / height, 0.1, 10000);
    cameraRef.current = camera;

    // Studio 3-point lighting
    const hemi = new THREE.HemisphereLight(0xffffff, 0xcbd5e1, 1.05);
    scene.add(hemi);

    const key = new THREE.DirectionalLight(0xffffff, 0.95);
    key.position.set(1.5, 2.2, 1.8);
    scene.add(key);

    const fill = new THREE.DirectionalLight(0xe2e8f0, 0.5);
    fill.position.set(-1.8, 1.2, -1.2);
    scene.add(fill);

    const rim = new THREE.DirectionalLight(0xffffff, 0.35);
    rim.position.set(0, -1.0, -1.5);
    scene.add(rim);

    // 3MF is Z-up -> rotate root group to Three.js Y-up
    const modelGroup = new THREE.Group();
    modelGroup.rotation.x = -Math.PI / 2;

    const materialsMap = new Map<number, THREE.MeshStandardMaterial>();
    for (const bucket of preview.buckets) {
      const geometry = new THREE.BufferGeometry();
      const positions =
        bucket.positions instanceof Float32Array ? bucket.positions : new Float32Array(bucket.positions);
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.computeVertexNormals();

      const material = new THREE.MeshStandardMaterial({
        color: new THREE.Color('#CBD5E1'),
        roughness: 0.45,
        metalness: 0.05,
        side: THREE.DoubleSide,
      });
      materialsMap.set(bucket.slotIndex, material);

      const mesh = new THREE.Mesh(geometry, material);
      modelGroup.add(mesh);
    }
    materialsRef.current = materialsMap;

    // Wrap rotated model to center on build plate (x=0, z=0, minY=0)
    const wrapper = new THREE.Group();
    wrapper.add(modelGroup);
    wrapper.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(modelGroup);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    modelGroup.position.set(-center.x, -box.min.y, -center.z);
    scene.add(wrapper);

    const maxDim = Math.max(size.x, size.y, size.z, 10);
    const gridSize = maxDim * 1.8;
    const grid = new THREE.GridHelper(gridSize, 16, 0x4a4e56, 0x2b2e34);
    grid.position.y = -0.02;
    grid.visible = showGrid;
    scene.add(grid);
    gridRef.current = grid;

    // Auto-fit camera distance from bounding sphere
    const sphere = new THREE.Sphere();
    new THREE.Box3().setFromObject(wrapper).getBoundingSphere(sphere);
    const radius = Math.max(sphere.radius, 1);
    const fovRad = THREE.MathUtils.degToRad(camera.fov);
    const dist = (radius / Math.sin(fovRad / 2)) * 1.45;
    camera.near = Math.max(dist / 500, 0.01);
    camera.far = dist * 40;
    camera.updateProjectionMatrix();

    const target = new THREE.Vector3(0, size.y * 0.45, 0);
    const initialPos = new THREE.Vector3(dist * 0.72, dist * 0.52, dist * 0.78);
    camera.position.copy(initialPos);
    camera.lookAt(target);

    initialViewRef.current = {
      position: initialPos.clone(),
      target: target.clone(),
    };

    // On-demand OrbitControls (enableDamping = false so idle GPU = 0%)
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false;
    controls.target.copy(target);
    controls.maxDistance = dist * 6;
    controls.minDistance = radius * 0.4;
    controls.update();
    controlsRef.current = controls;

    let rafId: number | null = null;
    const scheduleRender = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        try {
          renderer.render(scene, camera);
        } catch {
          onUnavailable?.();
        }
      });
    };
    scheduleRenderRef.current = scheduleRender;

    controls.addEventListener('change', scheduleRender);

    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const nextW = Math.max(Math.floor(entry.contentRect.width), 1);
      const nextH = Math.max(Math.floor(entry.contentRect.height), 1);
      camera.aspect = nextW / nextH;
      camera.updateProjectionMatrix();
      renderer.setSize(nextW, nextH);
      scheduleRender();
    });
    resizeObserver.observe(container);

    // Trigger initial render with current slot colors
    scheduleRender();

    return () => {
      scheduleRenderRef.current = null;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      resizeObserver.disconnect();
      controls.removeEventListener('change', scheduleRender);
      controls.dispose();
      controlsRef.current = null;
      cameraRef.current = null;
      gridRef.current = null;
      materialsRef.current.clear();

      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
          obj.geometry.dispose();
          if (Array.isArray(obj.material)) {
            obj.material.forEach((mat) => mat.dispose());
          } else {
            obj.material.dispose();
          }
        }
      });

      renderer.domElement.removeEventListener('webglcontextlost', lost);
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
    // Rebuild WebGL scene only when geometry payload changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview]);

  // Live in-place color, finish, and wireframe updates (< 1ms, no geometry rebuild)
  useEffect(() => {
    const bySlot = new Map(slotAppearances.map((a) => [a.slotIndex, a]));
    for (const [slotIndex, mat] of materialsRef.current.entries()) {
      const app = bySlot.get(slotIndex);
      const hex =
        viewMode === 'remapped'
          ? (app?.remappedHex ?? app?.originalHex ?? '#CBD5E1')
          : (app?.originalHex ?? '#CBD5E1');
      mat.color.set(hex);

      if (viewMode === 'remapped') {
        const preset = getFinishMaterialProps(app?.finish);
        mat.roughness = preset.roughness;
        mat.metalness = preset.metalness;
        mat.transparent = preset.transparent;
        mat.opacity = preset.opacity;
      } else {
        mat.roughness = 0.48;
        mat.metalness = 0.05;
        mat.transparent = false;
        mat.opacity = 1;
      }

      mat.wireframe = wireframe;
      mat.needsUpdate = true;
    }
    scheduleRenderRef.current?.();
  }, [preview, slotAppearances, viewMode, wireframe]);

  // Toggle build-plate grid visibility
  useEffect(() => {
    if (gridRef.current) {
      gridRef.current.visible = showGrid;
      scheduleRenderRef.current?.();
    }
  }, [showGrid]);

  const handleResetView = () => {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    const init = initialViewRef.current;
    if (!camera || !controls || !init) return;
    camera.position.copy(init.position);
    controls.target.copy(init.target);
    controls.update();
    scheduleRenderRef.current?.();
  };

  return (
    <div className="relative h-full w-full select-none">
      <div ref={containerRef} className="absolute inset-0" aria-label={`3D 预览：${fileName}`} />
      <div className="absolute left-4 top-4 w-44">
        <Segmented<ViewMode>
          label="预览颜色"
          value={viewMode}
          onChange={setViewMode}
          options={[
            { value: 'remapped', label: '耗材色' },
            { value: 'original', label: '原色' },
          ]}
        />
      </div>
      <div className="absolute right-4 top-4 flex gap-0.5">
        <IconButton label="底板网格" active={showGrid} onClick={() => setShowGrid((v) => !v)}>
          <Grid3x3 className="h-4 w-4" />
        </IconButton>
        <IconButton label="线框" active={wireframe} onClick={() => setWireframe((v) => !v)}>
          <Box className="h-4 w-4" />
        </IconButton>
        <IconButton label="重置视角" onClick={handleResetView}>
          <RotateCcw className="h-4 w-4" />
        </IconButton>
      </div>
      <div className="num pointer-events-none absolute bottom-3 left-4 text-xs text-faint">
        {preview.triangleCount.toLocaleString()} 面{preview.wasDecimated && ' · 已简化'}
      </div>
    </div>
  );
};

export default ThreeMfViewer;
