import { memo, useEffect, useRef } from 'react';
import { moveLabel, signedPoints, type BattleEvent } from './battleFeed';

type Point = [number, number];
type Palette = { rim: string; core: string; dark: string; cape: string; shade: string; mist: string };
const bull: Palette = { rim: '#65ffba', core: '#14884d', dark: '#041b17', cape: '#16d889', shade: '#05382b', mist: '#16ff9b' };
const bear: Palette = { rim: '#ff7e88', core: '#a31f37', dark: '#2a0714', cape: '#f14557', shade: '#491020', mist: '#ff414d' };
const anticipationMs = 150;
const lungeMs = 180;
const impactMs = 100;
const recoveryMs = 350;
const impactAt = anticipationMs + lungeMs;
const recoverAt = impactAt + impactMs;
const duration = recoverAt + recoveryMs;

function ease(value: number) {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

function motion(age: number) {
  if (age < anticipationMs) return { wind: ease(age / anticipationMs), reach: 0, hit: 0 };
  if (age < impactAt) {
    const reach = ease((age - anticipationMs) / lungeMs);
    return { wind: 1 - reach, reach, hit: 0 };
  }
  if (age < recoverAt) return { wind: 0, reach: 1, hit: 1 - (age - impactAt) / impactMs * 0.18 };
  const settle = ease((age - recoverAt) / recoveryMs);
  return { wind: 0, reach: 1 - settle, hit: 0.82 * (1 - settle) ** 2 };
}

function trace(ctx: CanvasRenderingContext2D, points: Point[]) {
  ctx.beginPath();
  ctx.moveTo(...points[0]);
  points.slice(1).forEach((joint) => ctx.lineTo(...joint));
}

function limb(ctx: CanvasRenderingContext2D, joints: Point[], tone: Palette, width: number, far = false) {
  trace(ctx, joints);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = far ? tone.core : tone.rim;
  ctx.lineWidth = width + 2;
  ctx.shadowColor = tone.mist;
  ctx.shadowBlur = far ? 5 : 14;
  ctx.stroke();
  ctx.shadowBlur = 0;
  const surface = ctx.createLinearGradient(0, joints[0][1] - 12, 22, joints[0][1] + 55);
  surface.addColorStop(0, tone.core);
  surface.addColorStop(1, tone.dark);
  ctx.strokeStyle = surface;
  ctx.lineWidth = width - 2;
  ctx.stroke();
  ctx.strokeStyle = far ? tone.core : tone.rim;
  ctx.globalAlpha = 0.42;
  ctx.lineWidth = 1.3;
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function roundPart(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, tone: Palette, glow: number) {
  const metal = ctx.createRadialGradient(x - radius * .5, y - radius * .8, 0, x + radius * .24, y + radius * .14, radius * 1.55);
  metal.addColorStop(0, tone.rim);
  metal.addColorStop(.24, tone.core);
  metal.addColorStop(.7, tone.dark);
  metal.addColorStop(1, tone.shade);
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = metal;
  ctx.fill();
  ctx.strokeStyle = tone.rim;
  ctx.shadowBlur = glow;
  ctx.shadowColor = tone.mist;
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.shadowBlur = 0;
}

function fighter(ctx: CanvasRenderingContext2D, direction: 1 | -1, tone: Palette, time: number,
  stance: { reach: number; wind: number; hit: number; heavy: boolean; guard: boolean; idle: boolean }) {
  const { reach, wind, hit, heavy, guard, idle } = stance;
  const breath = Math.sin(time / 470 + direction) * (idle ? 2.8 : 1.6);
  const step = reach * (heavy ? 69 : 60);
  const hurt = 23 * hit;
  const upperShift = reach * 24 - wind * 12 - hurt * .9;
  const hip: Point = [-3 + step * .13, -64 + reach * 8];
  const shoulder: Point = [11 + upperShift, -123 + breath + reach * 12 + (idle ? 4 : 0)];
  const head: Point = [shoulder[0] + 7, shoulder[1] - 34];
  const glove: Point = [guard ? 59 + reach * 70 + hit * 7 : 54 + reach * 93,
    shoulder[1] - 11 + reach * 13 - hit * 13 + (idle ? 21 : 0)];
  const backFoot: Point = [-46 - step * .53, 0];
  const otherFoot: Point = [45 + step * .32, 0];

  ctx.save();
  ctx.translate(direction * (-132 + step - hurt), 0);
  ctx.scale(direction, 1);

  const reflection = ctx.createRadialGradient(3, 3, 2, 3, 3, 83);
  reflection.addColorStop(0, tone.mist + '55');
  reflection.addColorStop(1, tone.mist + '00');
  ctx.fillStyle = reflection;
  ctx.beginPath();
  ctx.ellipse(3, 3, 84, 9, 0, 0, Math.PI * 2);
  ctx.fill();

  const flutter = Math.sin(time / 285 + direction) * 7;
  const capeEdge = -109 - reach * 35;
  const cape = ctx.createLinearGradient(-50, -138, -57, -38);
  cape.addColorStop(0, tone.cape);
  cape.addColorStop(.42, tone.shade);
  cape.addColorStop(1, tone.dark);
  ctx.beginPath();
  ctx.moveTo(shoulder[0] - 5, shoulder[1] - 4);
  ctx.bezierCurveTo(-27, -142, -73, -104 + flutter, capeEdge, -76 + flutter - reach * 25);
  ctx.bezierCurveTo(-89, -88 + flutter, -69, -42 + flutter, -47, -50);
  ctx.quadraticCurveTo(-15, -85, shoulder[0] - 3, shoulder[1] + 7);
  ctx.closePath();
  ctx.fillStyle = cape;
  ctx.fill();
  ctx.strokeStyle = tone.rim;
  ctx.shadowColor = tone.mist;
  ctx.shadowBlur = 9;
  ctx.lineWidth = 1.25;
  ctx.stroke();
  ctx.shadowBlur = 0;

  limb(ctx, [hip, [-31 - step * .26, -32], backFoot], tone, 14, true);
  const backHand: Point = [23 - wind * 11, -111 + breath + (idle ? 24 : 0)];
  limb(ctx, [shoulder, [-7 - wind * 8, -103 + (idle ? 10 : 0)], backHand], tone, 12, true);
  roundPart(ctx, ...backHand, 10, tone, 3);
  limb(ctx, [hip, [39 + step * .12, -41 - reach * 4], otherFoot], tone, 16);
  limb(ctx, [[backFoot[0] - 8, 0], [backFoot[0] + 4, 0]], tone, 10, true);
  limb(ctx, [[otherFoot[0] - 3, 0], [otherFoot[0] + 12, 0]], tone, 11);
  limb(ctx, [hip, shoulder], tone, 24);
  limb(ctx, [shoulder, [shoulder[0] + 19 + reach * 22, shoulder[1] + 21 - reach * 19], glove], tone, 13);
  roundPart(ctx, glove[0], glove[1], heavy ? 13 : 11, tone, hit > 0 ? 20 : 9);
  if (direction === 1) {
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(head[0] + side * 18, head[1] - 15);
      ctx.quadraticCurveTo(head[0] + side * 38, head[1] - 25, head[0] + side * 31, head[1] - 37);
      ctx.quadraticCurveTo(head[0] + side * 27, head[1] - 27, head[0] + side * 13, head[1] - 25);
      ctx.fillStyle = tone.core;
      ctx.strokeStyle = tone.rim;
      ctx.lineWidth = 1.5;
      ctx.fill();
      ctx.stroke();
    }
  } else {
    roundPart(ctx, head[0] - 21, head[1] - 24, 9, tone, 6);
    roundPart(ctx, head[0] + 19, head[1] - 24, 8, tone, 6);
  }
  roundPart(ctx, head[0], head[1], 29, tone, 21);

  const eyeY = head[1] + (idle ? 5 : 1);
  ctx.fillStyle = '#edfff9';
  ctx.shadowBlur = 13;
  ctx.shadowColor = tone.rim;
  ctx.beginPath();
  ctx.moveTo(head[0] + 1, eyeY - 3);
  ctx.lineTo(head[0] + 24, eyeY + 4);
  ctx.quadraticCurveTo(head[0] + 20, eyeY + (idle ? 10 : 14), head[0] + 12, eyeY + 9);
  ctx.quadraticCurveTo(head[0] + 6, eyeY + 6, head[0] + 1, eyeY - 3);
  ctx.fill();
  ctx.restore();

  return { x: direction * (-132 + step - hurt + glove[0]), y: glove[1] };
}

function impact(ctx: CanvasRenderingContext2D, x: number, y: number, intensity: number,
  progress: number, tone: Palette, heavy: boolean, combo: boolean) {
  const radius = (heavy ? 58 : 42) * (0.4 + progress * 0.9);
  const light = ctx.createRadialGradient(x, y, 0, x, y, radius);
  light.addColorStop(0, '#fff7dd');
  light.addColorStop(.18, '#ffda7b');
  light.addColorStop(.46, tone.mist + '80');
  light.addColorStop(1, tone.mist + '00');
  ctx.save();
  ctx.globalAlpha = Math.min(1, intensity);
  ctx.globalCompositeOperation = 'screen';
  ctx.fillStyle = light;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  ctx.strokeStyle = '#ffde96';
  ctx.lineWidth = heavy ? 2 : 1;
  for (let i = 0; i < (heavy || combo ? 16 : 9); i++) {
    const angle = i * 2.39996;
    const distance = radius * (0.5 + (i % 5) / 5);
    const tip: Point = [x + Math.cos(angle) * distance, y + Math.sin(angle) * distance];
    trace(ctx, [[x + Math.cos(angle) * 6, y + Math.sin(angle) * 6], tip]);
    ctx.stroke();
  }
  if (combo) {
    ctx.strokeStyle = tone.rim;
    ctx.beginPath();
    ctx.ellipse(x, y, radius * 1.2, radius * .76, -.25, .15, Math.PI * 1.65);
    ctx.stroke();
  }
  ctx.restore();
}

export const BattleFighters = memo(function BattleFighters({ event }: { event: BattleEvent | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const action = useRef<{ event: BattleEvent; at: number } | null>(null);
  const redraw = useRef<() => void>(() => {});

  useEffect(() => {
    const node = canvas.current;
    const ctx = node?.getContext('2d');
    if (!node || !ctx) return;
    const motionPreference = matchMedia('(prefers-reduced-motion: reduce)');
    let width = 0, height = 0, pixelRatio = 1, frame = 0;

    function paint(now: number) {
      if (!ctx || !width || !height) return;
      const active = action.current;
      const age = active ? now - active.at : duration;
      const attack = active && active.event.side !== 'NONE' && (age < duration || motionPreference.matches);
      const progress = motion(motionPreference.matches && attack ? impactAt - 60 : age);
      const heavy = active?.event.move === 'HEAVY';
      const guard = active?.event.move === 'GUARD';
      ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.translate(width / 2, height * .81);
      const scale = Math.min(width / (width < 600 ? 600 : 810), height / 418);
      ctx.scale(scale, scale);
      const time = motionPreference.matches ? 0 : now;
      const pose = (side: 'BULL' | 'BEAR') => ({
        reach: attack && active.event.side === side ? progress.reach : 0,
        wind: attack && active.event.side === side ? progress.wind : 0,
        hit: attack && active.event.side !== side ? progress.hit : 0,
        heavy, guard: Boolean(guard || attack && active.event.side !== side),
        idle: !attack && !guard,
      });
      const left = fighter(ctx, 1, bull, time, pose('BULL'));
      const right = fighter(ctx, -1, bear, time, pose('BEAR'));
      if (attack && !motionPreference.matches && age >= impactAt && age < recoverAt + 80) {
        const fist = active.event.side === 'BULL' ? left : right;
        const tone = active.event.side === 'BULL' ? bull : bear;
        const glow = Math.max(0, 1 - (age - impactAt) / (impactMs + 80));
        impact(ctx, fist.x, fist.y - 5, glow, 1 - glow, tone, heavy, active.event.combo);
      }
    }

    const animate = (now: number) => {
      paint(now);
      if (!motionPreference.matches) frame = requestAnimationFrame(animate);
    };
    const refresh = () => {
      cancelAnimationFrame(frame);
      if (motionPreference.matches) paint(performance.now());
      else frame = requestAnimationFrame(animate);
    };
    const resize = () => {
      width = node.clientWidth;
      height = node.clientHeight;
      pixelRatio = Math.min(2, window.devicePixelRatio || 1);
      node.width = Math.round(width * pixelRatio);
      node.height = Math.round(height * pixelRatio);
      paint(performance.now());
    };
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    resize();
    refresh();
    redraw.current = () => { if (motionPreference.matches) paint(performance.now()); };
    motionPreference.addEventListener('change', refresh);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      motionPreference.removeEventListener('change', refresh);
      redraw.current = () => {};
    };
  }, []);

  useEffect(() => {
    action.current = event ? { event, at: performance.now() } : null;
    redraw.current();
  }, [event]);

  return <>
    <canvas className="mw-fighters" ref={canvas} aria-hidden="true" />
    {event?.delta != null && event.side !== 'NONE' && <div className={'mw-impact mw-impact--' + event.side.toLowerCase()}
      key={event.id}><strong>{moveLabel(event)}</strong><span>{signedPoints(event.delta)} pts</span></div>}
  </>;
});
