import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { OrbitControls, Line } from '@react-three/drei';
import { Color, Matrix4, Sphere, Vector3, type InstancedMesh } from 'three';
import { ArrowsIn, ArrowsOut, ArrowCounterClockwise, Cube, CornersOut, SlidersHorizontal } from '@phosphor-icons/react';
import { useNavigate } from 'react-router-dom';
import { getTheme, subscribeTheme } from '@/lib/applyTheme';
import { Dropdown } from '@/components/common/Dropdown';
import { stockUrl } from '../market-pulse/stockDataService';
import { display, type Mapping, type Stock, type Metric, type Ranges } from './model';
import { color, scatter } from './scaling';

type Data = ReturnType<typeof scatter>;
type Point = Data['points'][number];
type Props = {
  rows: Stock[]; mapping: Mapping; update: (m: Mapping) => void; metrics: Metric[]; ranges: Ranges;
  selected?: string; focus?: { id: string }; select: (id: string | null) => void; fallback: () => void;
};
type XYZ = [number, number, number];
const grid: XYZ[] = [];
for (let i = -6; i <= 6; i++) {
  grid.push([i,-2.5,6],[i,-2.5,-6],[-6,-2.5,i],[6,-2.5,i],
    [i,-2.5,-6],[i,2.5,-6],[-6,-2.5,i],[-6,2.5,i]);
}
for (let y = -2.5; y <= 2.5; y++)
  grid.push([-6,y,6],[-6,y,-6],[-6,y,-6],[6,y,-6]);

// InstancedMesh's default raycast intersects every triangle of candidate spheres.
// Ray/sphere intersections give the same picking surface with one pass over the buffer.
const pick: InstancedMesh['raycast'] = function(this: InstancedMesh, raycaster, hits) {
  const ball = new Sphere(), hit = new Vector3(), matrix = new Matrix4();
  let best = Infinity, instanceId = -1;
  const point = new Vector3();
  for (let i = 0; i < this.count; i++) {
    this.getMatrixAt(i, matrix);
    ball.center.setFromMatrixPosition(matrix);
    ball.radius = matrix.elements[0];
    if (!raycaster.ray.intersectSphere(ball, hit)) continue;
    const distance = hit.distanceTo(raycaster.ray.origin);
    if (distance < best) { best = distance; instanceId = i; point.copy(hit); }
  }
  if (instanceId >= 0) hits.push({ distance: best, instanceId, point, object: this });
};

type CameraAction = { reset: boolean };
type SceneProps = Pick<Props, 'selected' | 'select' | 'focus' | 'fallback'> & {
  data: Data; labels: string[]; light: boolean; action: CameraAction; auto: boolean; open: (id: string) => void;
  overlay: RefObject<HTMLCanvasElement | null>; hovered?: string; hover: (id?: string) => void;
};
const tick = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2, notation: 'compact' });

function Scene({ data, labels, fallback, selected, select, focus, light, action, auto, open, overlay, hovered, hover }: SceneProps) {
  const mesh = useRef<InstancedMesh>(null!);
  const orbit = useRef<React.ComponentRef<typeof OrbitControls>>(null!);
  const { camera, size, invalidate, gl } = useThree();
  useLayoutEffect(() => {
    const canvas = gl.domElement;
    canvas.addEventListener('webglcontextlost', fallback);
    return () => canvas.removeEventListener('webglcontextlost', fallback);
  }, [gl, fallback]);
  const target = useRef<Vector3 | null>(null);
  const previous = useRef(new Map<string, Point>());
  const moving = useRef<{ index: number; current: Point; end: Point }[]>([]);
  const { points, domains } = data;
  const capacity = Math.max(10000, 2 ** Math.ceil(Math.log2(points.length || 1)));
  const active = points.find(p => p.row.id === selected);
  const prominent = useMemo(() => [...points].sort((a,b) => (b.row.marketCap ?? 0) - (a.row.marketCap ?? 0)).slice(0, 5), [points]);
  const lastAction = useRef(action);
  useLayoutEffect(() => {
    const direction = !action.reset || lastAction.current === action
      ? camera.position.clone().sub(orbit.current.target) : new Vector3(19, 6, 21);
    lastAction.current = action;
    const distance = Math.max(22.5, 35 * size.height / size.width);
    camera.position.copy(direction.normalize().multiplyScalar(distance));
    orbit.current.target.set(0,-1,0);
    camera.position.y -= 1;
    target.current = null;
    orbit.current.update();
    invalidate();
  }, [action, camera, size.width, size.height, invalidate]);
  useLayoutEffect(() => {
    const el = mesh.current;
    el.count = points.length;
    const next = new Map<string, Point>();
    const animations: typeof moving.current = [];
    const mat = new Matrix4(), tint = new Color();
    el.instanceColor?.clearUpdateRanges();
    el.instanceMatrix.clearUpdateRanges();
    points.forEach((p, i) => {
      const id = p.row.id, old = previous.current.get(id);
      const current = old ? { ...old, row: p.row } : { ...p, r: .001 };
      const highlight = selected === id || hovered === id;
      const end = { ...p, r: highlight ? Math.max(.20, p.r * 1.18) : p.r };
      if (highlight) end.tint = tint.set(p.tint).lerp(new Color('#ffffff'), .17).getStyle();
      if (current.tint !== end.tint || current.index !== i || !old || !el.instanceColor) {
        el.setColorAt(i, tint.set(end.tint));
        el.instanceColor!.addUpdateRange(i * 3, 3);
      }
      if (!old || current.index !== i) {
        el.setMatrixAt(i, mat.makeScale(current.r,current.r,current.r).setPosition(current.x,current.y,current.z));
        el.instanceMatrix.addUpdateRange(i * 16, 16);
      }
      if (current.x !== p.x || current.y !== p.y || current.z !== p.z || current.r !== end.r)
        animations.push({ index: i, current, end });
      current.tint = end.tint;
      current.index = i;
      next.set(id, current);
    });
    if (el.instanceColor?.updateRanges.length) el.instanceColor.needsUpdate = true;
    if (el.instanceMatrix.updateRanges.length) el.instanceMatrix.needsUpdate = true;
    previous.current = next;
    moving.current = animations;
    invalidate();
  }, [points, hovered, selected, invalidate]);
  useLayoutEffect(() => {
    const p = focus && previous.current.get(focus.id);
    if (p) { target.current = new Vector3(p.x,p.y,p.z).multiplyScalar(.7); invalidate(); }
  }, [focus, invalidate]);

  useFrame((_, delta) => {
    const factor = 1 - Math.exp(-12 * Math.min(delta, .05));
    if (target.current) {
      const controls = orbit.current;
      const offset = target.current.clone().sub(controls.target);
      if (offset.length() < .01) target.current = null;
      else {
        offset.multiplyScalar(factor);
        controls.target.add(offset);
        camera.position.add(offset);
        controls.update();
        invalidate();
      }
    }
    const el = mesh.current;
    if (moving.current.length) {
      const mat = new Matrix4();
      moving.current = moving.current.filter(({ current, end, index }) => {
        let done = true;
        for (const k of ['x','y','z','r'] as const) {
          const diff = end[k] - current[k];
          if (Math.abs(diff) > .001) { current[k] += diff * factor; done = false; }
          else current[k] = end[k];
        }
        el.setMatrixAt(index, mat.makeScale(current.r,current.r,current.r).setPosition(current.x,current.y,current.z));
        el.instanceMatrix.addUpdateRange(index * 16, 16);
        return !done;
      });
      el.instanceMatrix.needsUpdate = true;
      invalidate();
    }
    const canvas = overlay.current, ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const dpr = Math.min(2, devicePixelRatio);
    const { width, height } = size;
    if (canvas.width !== Math.round(width*dpr) || canvas.height !== Math.round(height*dpr)) {
      canvas.width = Math.round(width*dpr); canvas.height = Math.round(height*dpr);
    }
    ctx.setTransform(dpr,0,0,dpr,0,0);
    ctx.clearRect(0,0,width,height);
    camera.updateMatrixWorld();
    const boxes: number[][] = [];
    function label(x: number, y: number, z: number, text: string, dy: number, tag = false, title = false) {
      if (!ctx) return;
      const v = new Vector3(x,y,z).project(camera);
      if (Math.abs(v.z) > 1) return;
      ctx.font = (tag || title ? '600 12px' : '11px') + ' Segoe UI, sans-serif';
      const w = ctx.measureText(text).width / 2 + 5;
      const a = (1+v.x)*width/2, b = (1-v.y)*height/2;
      for (const [dx, offset] of (tag ? [[w+9,-23],[-w-9,-23],[w+9,25],[-w-9,25]] : [[0,dy]])) {
        const left = a+dx, top = b+offset;
        if (left-w < 0 || left+w > width || top < 10 || top > height-10 ||
          boxes.some(([i,j,r]) => Math.abs(i-left) < r+w && Math.abs(j-top) < 21)) continue;
        boxes.push([left,top,w]);
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        if (tag) {
          ctx.strokeStyle = light ? '#657873' : '#acb8b3';
          ctx.beginPath(); ctx.moveTo(a,b); ctx.lineTo(left,top); ctx.stroke();
          ctx.fillStyle = light ? '#ffffffed' : '#080e0ded';
          ctx.beginPath(); ctx.roundRect(left-w,top-10,w*2,20,4); ctx.fill(); ctx.stroke();
        }
        ctx.fillStyle = light ? '#263e39' : '#edf4f2';
        ctx.fillText(text,left,top); break;
      }
    }
    const ids = new Set([hovered, selected, ...prominent.map(p => p.row.id)]);
    ids.forEach(id => {
      const p = id && previous.current.get(id);
      if (p) label(p.x,p.y,p.z,p.row.symbol,0,true);
    });
    label(0,-2.5,6,labels[0],39,false,true);
    label(6,-2.5,0,labels[1],39,false,true);
    label(-6,2.5,6,labels[2],-23,false,true);
    domains.forEach((axis,i) => {
      for (let j=0; j<=6; j++) {
        if (axis.min === axis.max && j !== 3) continue;
        const t = j/6, s = tick.format(axis.original(t));
        if (i === 0) label(12*t-6,-2.5,6,s,15);
        if (i === 1) label(6,-2.5,6-12*t,s,15);
        if (i === 2) label(-6,5*t-2.5,6,s,0);
      }
    });
  });

  const point = (e: ThreeEvent<MouseEvent>) => points[e.instanceId ?? -1]?.row;
  return <>
    <ambientLight intensity={1.1} /><directionalLight position={[-4,9,6]} intensity={2.4} />
    <Line points={grid} segments color={light ? '#557f78' : '#87aaa5'} opacity={.28} transparent lineWidth={1} />
    <instancedMesh key={capacity} ref={mesh} args={[undefined,undefined,capacity]} frustumCulled={false} raycast={pick}
      onPointerMove={e => { if (!e.buttons) hover(point(e)?.id); }} onPointerOut={() => hover()}
      onClick={e => {
        const row = point(e);
        if (!row || e.delta > 4) return;
        e.stopPropagation();
        if (e.ctrlKey || e.metaKey) window.open(stockUrl(row.id), '_blank', 'noopener');
        else select(row.id);
      }} onDoubleClick={e => { const row = point(e); if (row) open(row.id); }}>
      <sphereGeometry args={[1,16,12]} /><meshStandardMaterial roughness={.36} metalness={.08} />
    </instancedMesh>
    {active && <Line segments dashed dashSize={.12} gapSize={.09} color={light ? '#147251' : '#b2e5d1'} points={[
      [active.x,active.y,active.z],[active.x,-2.5,active.z],
      [active.x,-2.5,active.z],[active.x,-2.5,6],
      [active.x,-2.5,active.z],[6,-2.5,active.z],
    ]} />}
    <OrbitControls ref={orbit} enableDamping autoRotate={auto} autoRotateSpeed={.65} minDistance={3} maxDistance={110}
      onStart={() => { target.current = null; hover(); }} />
  </>;
}

export default function StockScatter3D({ rows, mapping: m, update, metrics, ranges, selected, select, focus, fallback }: Props) {
  const data = useMemo(() => scatter(rows,m), [rows,m]);
  const light = useSyncExternalStore(subscribeTheme, getTheme) === 'light';
  const navigate = useNavigate();
  const [hovered, hover] = useState<string>();
  const [action, act] = useState({ reset: true });
  const [settings, setSettings] = useState(false);
  const [full, maximize] = useState(false);
  const overlay = useRef<HTMLCanvasElement>(null);
  const tip = rows.find(row => row.id === hovered);
  const scores: Record<string,string> = { valuationScore: 'Valuation', momentumScore: 'Momentum', qualityScore: 'Profitability' };
  const name = (key: string) => scores[key] ?? metrics.find(t => t.id === key)?.label ?? key;
  const categorical = ['sector','industry'].includes(m.color);
  const legend = categorical ? [...new Set(data.points.map(p => String(p.row[m.color] ?? 'Unknown')))] : [];
  const picker = (key: 'x'|'y'|'z'|'size'|'color', label: string) =>
    <label key={key}>{label}<Dropdown aria-label={label + ' metric'} value={m[key]}
      onChange={e => update({ ...m, [key]: e.target.value })}>
      {key === 'color' && Object.entries(scores).map(([id, title]) => <option key={id} value={id}
        disabled={!rows.some(row => typeof row[id] === 'number')}>{title} score</option>)}
      {metrics.filter(t => t.numeric || key === 'color' && ['sector','industry'].includes(t.id)).map(t =>
        <option key={t.id} value={t.id} disabled={!ranges[t.id]}>{t.label}</option>)}
    </Dropdown></label>;
  useLayoutEffect(() => {
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') { maximize(false); setSettings(false); } };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, []);
  return <section className={'sc-card sc-plot' + (full ? ' sc-full' : '')}>
    <div className="sc-tools">
      {picker('x','X')}{picker('y','Y')}{picker('z','Z')}
      <button title="Size, color and scales" aria-label="Plot settings" onClick={() => setSettings(!settings)}><SlidersHorizontal size={17} /></button>
      <button title="Reset camera" onClick={() => act({ reset: true })}><ArrowCounterClockwise size={17} /></button>
      <button title="Fit all" onClick={() => act({ reset: false })}><CornersOut size={17} /></button>
      <button title="Fullscreen" onClick={() => maximize(!full)}>{full ? <ArrowsIn size={17} /> : <ArrowsOut size={17} />}</button>
      {settings && <div className="sc-pop">
        {picker('size','Size')}{picker('color','Color')}
        <label>Intensity<input type="range" min=".25" max="3" step=".25" value={m.intensity} disabled={categorical}
          onChange={e => update({ ...m, intensity: Number(e.target.value) })} /></label>
        <label>Neutral ±<input type="number" min="0" step=".1" value={m.threshold} disabled={categorical}
          onChange={e => update({ ...m, threshold: Math.max(0,Number(e.target.value)) })} /></label>
        {(['log','clip','auto'] as const).map((key,i) => <label key={key}>
          <input type="checkbox" checked={m[key]} onChange={() => update({ ...m, [key]: !m[key] })} />
          {['Log scale on positive axes','Clip outer 2% per tail','Auto-rotate'][i]}</label>)}
        <button onClick={() => setSettings(false)}>Done</button>
      </div>}
    </div>
    <div className="sc-scene">
      <Canvas frameloop="demand" dpr={[1,1.75]} camera={{ fov: 32, position: [19,6,21] }}
        onPointerMissed={() => select(null)}>
        <Scene {...{ data, light, fallback, action, selected, select, focus, overlay, hovered, hover }} auto={m.auto}
          labels={data.keys.map((k,i) => name(k) + (data.domains[i].logarithmic ? ' (log)' : ''))}
          open={id => navigate(stockUrl(id))} />
      </Canvas>
      <canvas ref={overlay} className="sc-overlay" />
      {!data.points.length && <p className="sc-empty">{rows.length ? 'No stocks have all three axis values' : 'No stocks to plot'}</p>}
      {tip && <div className="sc-tip"><strong>{tip.symbol} · {tip.company}</strong>
        {[...new Set(['price','changePct','marketCap',...data.keys,m.size,m.color])].map(key =>
          <div className="sc-line" key={key}>{name(key)}<b>{display(tip,key)}</b></div>)}</div>}
    </div>
    <div className="sc-legend"><span>{data.excluded.toLocaleString('en-IN')} excluded</span><Cube size={16} />{name(m.color)}{scores[m.color] ? ' vs 50' : ''}
      {(categorical ? legend : ['> +' + m.threshold, '±' + m.threshold, '< −' + m.threshold]).map((text,i) =>
        <span key={text}><i style={{ background: categorical ? color(text === 'Unknown' ? undefined : text,0,1) : ['#00ed68','#92989a','#ff545b'][i] }} />{text}</span>)}
      <span>Size · {name(m.size)}</span>
    </div>
  </section>;
}
