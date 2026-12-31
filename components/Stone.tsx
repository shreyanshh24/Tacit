"use client";

import { useEffect, useRef } from "react";
import { MAX_DRIFTS, SLOTS, driftEnd } from "@/lib/rings";
import { stone } from "@/lib/stone";

const VERTEX = `attribute vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }`;
const FRAGMENT = `
precision highp float;
uniform vec2 centre; uniform float R, time, count, active, glow, fade, light;
uniform vec3 pull;          // angle, radius, strength
uniform vec4 drift[3];      // ring radius, start angle, end angle, distance
uniform vec2 state[3];      // how much is drawn, whether it is selected

float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y);
}
float fbm(vec2 p){ return noise(p)*.55 + noise(p*2.1+3.7)*.28 + noise(p*4.3+9.1)*.17; }
// Milk, clay, rust, plum and smoke, from the heart outwards.
vec3 band(float i){
  i = mod(i, 9.);
  if(i<.5) return vec3(.93,.89,.83); if(i<1.5) return vec3(.84,.62,.49);
  if(i<2.5) return vec3(.64,.27,.19); if(i<3.5) return vec3(.91,.80,.71);
  if(i<4.5) return vec3(.38,.13,.17); if(i<5.5) return vec3(.70,.47,.48);
  if(i<6.5) return vec3(.23,.18,.27); if(i<7.5) return vec3(.36,.50,.61);
  return vec3(.70,.80,.84);
}
void main(){
  vec2 q = (gl_FragCoord.xy - centre) / R; q.y = -q.y;
  float len = length(q), a = atan(q.y, q.x), px = 1./R;
  if(len > 1.32) discard;
  float w = 1. + .034*sin(2.*a+.6+time*.13) + .017*sin(3.*a+1.9-time*.1) + .007*sin(7.*a+time*.17);
  float r = len / w;
  float turn = atan(sin(a-pull.x), cos(a-pull.x));
  r -= pull.z * .045 * exp(-turn*turn/.2) * exp(-pow((r-pull.y)/.24, 2.));

  // The bands flow past each other, but each stays on its own ring.
  vec2 d = vec2(cos(a), sin(a));
  float flow = fbm(d*2.2 + vec2(r*2.6 - time*.05, time*.04)) - .5;
  float n = max(count - 1., 1.), x = (r - .13)/.87*n;
  float soft = x + flow*.62, i = floor(soft + .5), f = soft + .5 - i;
  float e = min(.18, 3.*px*n + .05);
  // With few decisions there are few rings, so pick their colours from across the stone.
  float s = count < 5. ? 2. : 1.;
  vec3 c = mix(band(i*s), band((i+1.)*s), smoothstep(1.-e, 1., f));
  // Uneven hairline layers inside each band, finer than the bands themselves.
  float layer = noise(vec2((r + flow*.07)*62., i*5.)) *.6 + noise(vec2((r + flow*.07)*150., 3.))*.4;
  c *= .84 + .32*layer;
  c = mix(c, c*c*1.15, .45*smoothstep(.2, .9, noise(vec2(i*3.1, 7.) + d*1.3 + time*.02)));

  // Crystals at the heart.
  float heart = smoothstep(.15, .07, r + flow*.05);
  float facet = noise(q*46. + 4.)*.6 + noise(q*95.)*.4;
  c = mix(c, mix(vec3(.55,.60,.66), vec3(1.), pow(facet, 1.6)) , heart*.85);

  // Light passes through the slice from a slowly turning side.
  float sun = dot(d, vec2(cos(time*.09-2.2), sin(time*.09-2.2)));
  c *= .80 + .26*sun*smoothstep(.1, 1., r) + .20*(1.-r);
  c += .035*(hash(gl_FragCoord.xy) - .5);

  // Light up one ring and quiet the rest.
  float near = abs(x - active);
  c *= mix(1., .52, glow*smoothstep(.42, .62, near));
  c = mix(c, vec3(1.,.97,.92), glow*.9*smoothstep(2.6*px*n, 1.*px*n, abs(near-.5)));

  float alpha = smoothstep(1.+1.5*px, 1.-1.5*px, r);
  c *= mix(1., .62, smoothstep(.985, 1., r));

  for(int k=0;k<3;k++){
    if(state[k].x < .01) continue;
    float span = drift[k].z - drift[k].y, way = sign(span);
    float t = mod((a - drift[k].y)*way, 6.2831853)/abs(span);
    if(t > state[k].x) continue;
    float off = abs(len/w - (drift[k].x + drift[k].w*t*t))*R, wide = mix(2., 3.6, state[k].y);
    float line = smoothstep(wide+1., wide-.6, off), edge = smoothstep(wide+5., wide, off)*.75;
    c = mix(c, vec3(.05,.04,.05), edge*alpha); c = mix(c, mix(vec3(1.,.97,.92), vec3(.2,.1,.1), light*(1.-alpha)), line);
    alpha = max(alpha, line);
  }
  gl_FragColor = vec4(c*alpha*fade, alpha*fade);
}`;

type Spot = { x: number; y: number; r: number };
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

export default function Stone() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const gl = canvas.getContext("webgl", { alpha: true, antialias: false, powerPreference: "low-power" });
    if (!gl) { document.documentElement.dataset.stone = "off"; return; }
    const program = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { document.documentElement.dataset.stone = "off"; return; }
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.bindAttribLocation(program, 0, "p");
    gl.vertexAttribPointer(gl.getAttribLocation(program, "p"), 2, gl.FLOAT, false, 0, 0);
    gl.enable(gl.SCISSOR_TEST);
    const at = (name: string) => gl.getUniformLocation(program, name);
    const u = { centre: at("centre"), R: at("R"), time: at("time"), count: at("count"), active: at("active"), glow: at("glow"),
      fade: at("fade"), light: at("light"), pull: at("pull"), drift: at("drift"), state: at("state") };
    const rad = Math.PI / 180;

    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    const pointer = { x: -1e4, y: -1e4 };
    const track = (e: PointerEvent) => { if (e.pointerType === "mouse") { pointer.x = e.clientX; pointer.y = e.clientY; } };
    const leave = () => { pointer.x = pointer.y = -1e4; };
    window.addEventListener("pointermove", track, { passive: true });
    document.documentElement.addEventListener("pointerleave", leave);

    let frame = 0, last = performance.now(), key = "";
    let spot: Spot | null = null, from: Spot | null = null, home: HTMLElement | null = null, travel = 1;
    let pace = 1, rings = 9, active = 0, glow = 0, fade = 0;
    const pull = { a: 0, r: 0, k: 0 };
    const lines = Array.from({ length: MAX_DRIFTS }, () => ({ radius: 1, drawn: 0, on: 0 }));

    function draw(now: number) {
      frame = requestAnimationFrame(draw);
      const step = Math.min(0.05, (now - last) / 1000), calm = still.matches; last = now;
      const ease = (speed: number) => calm ? 1 : 1 - Math.exp(-step * speed);
      const place = stone.place, scene = place?.scene;

      // Where the page wants it. A new page starts a glide; scrolling is followed exactly.
      const box = place?.el.getBoundingClientRect();
      const visible = !!box && box.width > 0;
      const goal = visible ? { x: box.left + box.width / 2, y: box.top + box.height / 2, r: Math.min(box.width, box.height) / 2 } : null;
      if (goal && place!.el !== home) { from = spot; home = place!.el; travel = spot && !calm ? 0 : 1; }
      travel = Math.min(1, travel + step / 1.15);
      if (goal) {
        const t = travel < 0.5 ? 4 * travel ** 3 : 1 - (-2 * travel + 2) ** 3 / 2;
        spot = from && t < 1 ? { x: mix(from.x, goal.x, t), y: mix(from.y, goal.y, t), r: mix(from.r, goal.r, t) } : goal;
      }
      fade += ((goal ? 1 : 0) - fade) * ease(goal ? 3 : 2);

      pace += ((scene?.pace ?? 1) - pace) * ease(1.5);
      if (!calm) stone.time += step * pace;
      rings += ((scene?.rings ?? rings) - rings) * ease(3.5);
      const lit = scene ? scene.active : -1;
      if (lit >= 0) active = glow < 0.05 ? lit : active + (lit - active) * ease(9);
      glow += ((lit >= 0 ? 1 : 0) - glow) * ease(6);
      lines.forEach((line, i) => {
        const next = scene?.drifts[i];
        if (next) line.radius = next.radius;
        line.drawn += ((next && travel >= 1 ? 1 : 0) - line.drawn) * ease(next ? 2.6 : 8);
        line.on += ((next?.on ? 1 : 0) - line.on) * ease(9);
      });

      const dpr = Math.min(window.devicePixelRatio || 1, 1.5), W = Math.round(innerWidth * dpr), H = Math.round(innerHeight * dpr);
      const light = getComputedStyle(canvas).color === "rgb(0, 0, 0)" ? 1 : 0;
      if (spot && !calm) {
        const dx = pointer.x - spot.x, dy = pointer.y - spot.y, r = Math.hypot(dx, dy) / Math.max(spot.r, 1);
        pull.k += ((r < 1.1 ? 1 : 0) - pull.k) * ease(5);
        if (r < 1.1) {
          const a = Math.atan2(dy, dx), fresh = pull.k < 0.05;
          pull.a = fresh ? a : pull.a + Math.atan2(Math.sin(a - pull.a), Math.cos(a - pull.a)) * ease(9);
          pull.r = fresh ? r : pull.r + (r - pull.r) * ease(9);
        }
      }
      // With motion turned off, only redraw when something really changed.
      const now_ = calm ? JSON.stringify([spot, W, H, lit, rings, lines, fade, light]) : "";
      if (calm && now_ === key) return;
      key = now_;

      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; gl!.viewport(0, 0, W, H); }
      gl!.scissor(0, 0, W, H); gl!.clearColor(0, 0, 0, 0); gl!.clear(gl!.COLOR_BUFFER_BIT);
      if (!spot || spot.r < 2 || fade < 0.01) return;
      const cx = spot.x * dpr, cy = H - spot.y * dpr, R = spot.r * dpr, reach = Math.ceil(R * 1.33);
      gl!.scissor(Math.floor(cx - reach), Math.floor(cy - reach), reach * 2, reach * 2);
      gl!.uniform2f(u.centre, cx, cy); gl!.uniform1f(u.R, R); gl!.uniform1f(u.time, stone.time); gl!.uniform1f(u.count, Math.max(rings, 1));
      gl!.uniform1f(u.active, active); gl!.uniform1f(u.glow, glow); gl!.uniform1f(u.fade, fade); gl!.uniform1f(u.light, light);
      gl!.uniform3f(u.pull, pull.a, pull.r, pull.k);
      gl!.uniform4fv(u.drift, lines.flatMap((l, i) => [l.radius, SLOTS[i][0] * rad, SLOTS[i][1] * rad, SLOTS[i][2]]));
      gl!.uniform2fv(u.state, lines.flatMap(l => [l.drawn, l.on]));
      gl!.drawArrays(gl!.TRIANGLES, 0, 3);

      place?.el.querySelectorAll<HTMLElement>("[data-drift]").forEach(label => {
        const i = Number(label.dataset.drift), [x, y] = driftEnd(lines[i].radius, i, stone.time);
        label.style.left = 50 + (x * spot!.r * 100) / box!.width + "%";
        label.style.top = 50 + (y * spot!.r * 100) / box!.height + "%";
        label.style.opacity = String(Math.max(0, lines[i].drawn * 2 - 1));
      });
    }
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", track);
      document.documentElement.removeEventListener("pointerleave", leave);
    };
  }, []);
  return <canvas ref={ref} aria-hidden="true" className="stone" />;
}
