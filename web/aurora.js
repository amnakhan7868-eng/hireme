// Ambient background: three soft colour fields drifting slowly behind the glass, drawn by a tiny WebGL shader.
// Low cost by design: rendered at a fraction of screen size (it is blurry anyway), capped at 24 fps, paused when
// the tab is hidden, and drawn once (static) for people who prefer reduced motion. Without WebGL the CSS gradient
// background shows instead. Colours come from CSS variables, so light and dark themes each get their own.
(() => {
  const c = document.getElementById("aurora");
  if (!c) return;
  const gl = c.getContext("webgl", { alpha: false, antialias: false, depth: false, powerPreference: "low-power", preserveDrawingBuffer: false });
  if (!gl) { c.remove(); return; }

  const VS = "attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}";
  const FS = `precision mediump float;
uniform vec2 r;uniform float t;uniform vec3 base,c1,c2,c3;
float blob(vec2 uv,vec2 c,float s){vec2 d=uv-c;return exp(-dot(d,d)/s);}
void main(){
  float a=r.x/r.y;vec2 uv=gl_FragCoord.xy/r;uv.x*=a;
  uv+=.04*vec2(sin(uv.y*2.6+t*.11),cos(uv.x*2.2-t*.09));
  vec2 p1=vec2(a*(.82+.08*sin(t*.050)),.95+.05*cos(t*.043));
  vec2 p2=vec2(a*(.06+.07*cos(t*.047)),.04+.06*sin(t*.061));
  vec2 p3=vec2(a*(.50+.22*sin(t*.031+1.3)),.52+.16*cos(t*.037+.7));
  vec3 col=base;
  col=mix(col,c1,blob(uv,p1,.20)*.90);
  col=mix(col,c2,blob(uv,p2,.17)*.80);
  col=mix(col,c3,blob(uv,p3,.09)*.40);
  gl_FragColor=vec4(col,1.);
}`;
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null; };
  const vs = sh(gl.VERTEX_SHADER, VS), fs = sh(gl.FRAGMENT_SHADER, FS);
  if (!vs || !fs) { c.remove(); return; }
  const pr = gl.createProgram(); gl.attachShader(pr, vs); gl.attachShader(pr, fs); gl.linkProgram(pr);
  if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) { c.remove(); return; }
  gl.useProgram(pr);
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); // one oversized triangle covers the screen
  const loc = gl.getAttribLocation(pr, "p"); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const U = Object.fromEntries(["r", "t", "base", "c1", "c2", "c3"].map((n) => [n, gl.getUniformLocation(pr, n)]));

  const rgb = (v) => { const m = String(v).trim().match(/^#?([0-9a-f]{6})$/i); if (!m) return [0.95, 0.94, 0.92]; const n = parseInt(m[1], 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };
  function colours() {
    const s = getComputedStyle(document.documentElement);
    gl.uniform3fv(U.base, rgb(s.getPropertyValue("--wall")));
    gl.uniform3fv(U.c1, rgb(s.getPropertyValue("--aurora-1")));
    gl.uniform3fv(U.c2, rgb(s.getPropertyValue("--aurora-2")));
    gl.uniform3fv(U.c3, rgb(s.getPropertyValue("--aurora-3")));
  }
  const SCALE = 0.33;
  function resize() {
    const w = Math.max(1, Math.round(innerWidth * SCALE)), h = Math.max(1, Math.round(innerHeight * SCALE));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; gl.viewport(0, 0, w, h); gl.uniform2f(U.r, w, h); }
  }
  const still = () => !!(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);
  let t = 40 + Math.random() * 200, last = 0, raf = 0;
  const draw = () => { resize(); gl.uniform1f(U.t, t); gl.drawArrays(gl.TRIANGLES, 0, 3); };
  function frame(now) {
    raf = 0;
    if (document.hidden || still()) { draw(); return; }
    if (now - last >= 1000 / 24) { t += (now - last) / 1000 * (last ? 1 : 0); last = now; draw(); }
    raf = requestAnimationFrame(frame);
  }
  const startLoop = () => { if (!raf) { last = 0; raf = requestAnimationFrame(frame); } };
  colours(); draw(); c.classList.add("on");
  startLoop();
  addEventListener("resize", () => { draw(); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) startLoop(); });
  if (window.matchMedia) {
    matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => { colours(); draw(); });
    matchMedia("(prefers-reduced-motion: reduce)").addEventListener?.("change", startLoop);
  }
  new MutationObserver(() => { colours(); draw(); }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  c.addEventListener("webglcontextlost", (e) => { e.preventDefault(); c.remove(); }); // fall back to the CSS background
})();
