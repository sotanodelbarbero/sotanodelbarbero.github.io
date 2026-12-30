/* =========================================================
   Las piezas en 3D de la portada: tijeras, navaja y poste. Se modelan
   aquí mismo (no hay archivos que bajar) y cambian al ir bajando.
   Si el equipo no puede con 3D, se quedan las imágenes fijas.
   ========================================================= */
window.Piezas3D = async function (lienzo, opciones = {}) {
  const T = await import("https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.min.js");
  const ren = new T.WebGLRenderer({ canvas: lienzo, antialias: true, alpha: true, powerPreference: "high-performance", preserveDrawingBuffer: !!opciones.foto });
  ren.setPixelRatio(Math.min(devicePixelRatio || 1, opciones.guion ? 1.5 : 1.75));
  ren.toneMapping = T.ACESFilmicToneMapping; ren.toneMappingExposure = 1.05;
  const escena = new T.Scene(), camara = new T.PerspectiveCamera(28, 1, .1, 60); camara.position.set(0, 0, 17);

  // Estudio a oscuras con tiras de luz: de ahí salen los reflejos del metal
  const estudio = new T.Scene(); estudio.background = new T.Color(0x040404);
  const tira = (x, y, z, w, h, color, fuerza) => { const m = new T.Mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ color: new T.Color(color).multiplyScalar(fuerza), side: T.DoubleSide })); m.position.set(x, y, z); m.lookAt(0, 0, 0); estudio.add(m); };
  tira(-7, 3, 5, 1.6, 9, 0xfff3e2, 9); tira(8, 1, 2, 1, 11, 0xffc27a, 10); tira(0, 9, 1, 9, 2, 0xffffff, 5); tira(3, -2, 9, 5, 1.2, 0xffe2bd, 1.6); tira(-3, 0, -9, 8, 5, 0x8a5a2a, 1.2);
  const pm = new T.PMREMGenerator(ren); escena.environment = pm.fromScene(estudio, .03).texture; pm.dispose();
  const luz = new T.DirectionalLight(0xfff0dc, 1.6); luz.position.set(-5, 6, 7); escena.add(luz);
  const orilla = new T.DirectionalLight(0xffa950, 2.4); orilla.position.set(7, 1, -4); escena.add(orilla);

  const acero = new T.MeshStandardMaterial({ color: 0xcfcac2, metalness: 1, roughness: .24 });
  const pulido = new T.MeshStandardMaterial({ color: 0xe6e1d9, metalness: 1, roughness: .13 });
  const oro = new T.MeshStandardMaterial({ color: 0xcf9650, metalness: 1, roughness: .22 });
  const laca = new T.MeshPhysicalMaterial({ color: 0x120d0a, roughness: .35, clearcoat: 1, clearcoatRoughness: .08 });
  const pieza = (g, m, x = 0, y = 0, z = 0) => { const k = new T.Mesh(g, m); k.position.set(x, y, z); return k; };
  const v = (...p) => p.map(([x, y, z = 0]) => new T.Vector3(x, y, z));
  // Tubo que se adelgaza: sigue una curva con el grueso que diga r(t)
  const tubo = (pts, r, plano = 1) => {
    const curva = new T.CatmullRomCurve3(v(...pts)), g = new T.TubeGeometry(curva, 48, 1, 20, false), p = g.attributes.position, c = new T.Vector3();
    for (let i = 0; i <= 48; i++) { curva.getPointAt(i / 48, c); for (let j = 0; j <= 20; j++) { const k = i * 21 + j, q = r(i / 48); p.setXYZ(k, c.x + (p.getX(k) - c.x) * q, c.y + (p.getY(k) - c.y) * q, (c.z + (p.getZ(k) - c.z) * q) * plano); } }
    g.computeVertexNormals(); return g;
  };
  const plancha = (dibuja, grueso, bisel) => { const s = new T.Shape(); dibuja(s); const g = new T.ExtrudeGeometry(s, { depth: grueso, bevelEnabled: true, bevelThickness: bisel, bevelSize: bisel, bevelSegments: 4, curveSegments: 40 }); g.translate(0, 0, -grueso / 2); return g; };

  // Las caras planas se ven planas: se curva la normal para que la luz haga degradado, como en una hoja vaciada
  const curvar = (g, eje, fuerza, otro = 0) => {
    g.computeBoundingBox(); const b = g.boundingBox, p = g.attributes.position, n = g.attributes.normal, m = new T.Vector3(), e = eje === "x" ? 0 : 1, lo = [b.min.x, b.min.y], hi = [b.max.x, b.max.y];
    for (let i = 0; i < p.count; i++) { if (Math.abs(n.getZ(i)) < .9) continue; const q = [p.getX(i), p.getY(i)], u = (k) => (q[k] - lo[k]) / (hi[k] - lo[k]) * 2 - 1; const d = [0, 0]; d[e] = u(e) * fuerza; d[1 - e] = u(1 - e) * otro; m.set(d[0], d[1], Math.sign(n.getZ(i))).normalize(); n.setXYZ(i, m.x, m.y, m.z); }
    return g;
  };
  const tapon = (q, m, x, y, z = 0, pl = 1) => { const k = pieza(new T.SphereGeometry(q, 24, 16), m, x, y, z); k.scale.z = pl; return k; };

  // ---------- Tijeras ----------
  const tijeras = new T.Group(), hojas = [];
  for (const l of [1, -1]) {
    const h = new T.Group();
    h.add(pieza(curvar(plancha((s) => { s.moveTo(-.2, -.42); s.quadraticCurveTo(-.3, 0, -.24, .5); s.lineTo(-.03, 3.55); s.quadraticCurveTo(.02, 3.64, .06, 3.54); s.lineTo(.25, .5); s.quadraticCurveTo(.3, 0, .14, -.42); s.closePath(); }, .05, .045), "x", .5, .55), acero));
    // Vaciado de la hoja: una cara pulida que agarra otra luz
    h.add(pieza(curvar(plancha((s) => { s.moveTo(-.02, .62); s.lineTo(.03, 3.2); s.lineTo(.17, .62); s.closePath(); }, .02, .015), "x", -.7, -.6), pulido, 0, 0, .085 * l));
    h.add(pieza(tubo([[-.03, -.3], [-.12, -.85], [-.36, -1.45], [-.52, -1.86]], (t) => .2 - .07 * Math.sin(t * Math.PI * .8), .75), acero));
    const aro = pieza(new T.TorusGeometry(.5, .105, 24, 80), acero, -.78, -2.28); aro.scale.set(.92, 1.1, .8); h.add(aro);
    const dentro = pieza(new T.TorusGeometry(.42, .035, 16, 80), oro, -.78, -2.28); dentro.scale.set(.9, 1.1, 1); h.add(dentro);
    if (l === 1) h.add(pieza(tubo([[-1.02, -2.72], [-1.2, -3.02], [-1.5, -3.2], [-1.8, -3.16]], (t) => .1 - .03 * t, .8), acero), tapon(.075, acero, -1.8, -3.16, 0, .8));
    const cara = new T.Group(); cara.add(h); h.scale.x = l; h.position.z = .075 * l; hojas.push([cara, l]); tijeras.add(cara);
  }
  tijeras.add(pieza(new T.CylinderGeometry(.19, .21, .12, 48).rotateX(Math.PI / 2), oro, 0, 0, .22), pieza(new T.BoxGeometry(.27, .045, .03), laca, 0, 0, .285));
  tijeras.children.at(-1).rotation.z = .7;
  const abrir = (a) => hojas.forEach(([g, l]) => { g.rotation.z = -l * a; }); abrir(.2);

  // ---------- Navaja ----------
  const navaja = new T.Group(), cuerpoN = new T.Group(), hojaN = new T.Group();
  const cacha = curvar(plancha((s) => { s.moveTo(-.02, -.24); s.bezierCurveTo(1.2, -.42, 2.7, -.36, 4.05, .1); s.quadraticCurveTo(4.36, .26, 4.2, .48); s.quadraticCurveTo(4.08, .6, 3.86, .52); s.bezierCurveTo(2.6, .12, 1.2, .04, 0, .22); s.quadraticCurveTo(-.26, .16, -.26, 0); s.quadraticCurveTo(-.26, -.18, -.02, -.24); }, .05, .05), "y", 1.1, .3);
  for (const z of [-.15, .15]) cuerpoN.add(pieza(cacha, laca, 0, 0, z));
  for (const [x, y] of [[0, 0], [2.1, -.13], [4.02, .3]]) cuerpoN.add(pieza(new T.CylinderGeometry(.085, .085, .52, 32).rotateX(Math.PI / 2), oro, x, y));
  const punta = plancha((s) => { s.moveTo(-.2, -.2); s.lineTo(.42, -.24); s.quadraticCurveTo(.5, 0, .4, .2); s.lineTo(-.2, .18); s.quadraticCurveTo(-.24, 0, -.2, -.2); }, .012, .01); for (const z of [-.215, .215]) cuerpoN.add(pieza(punta, oro, 0, 0, z));
  hojaN.add(pieza(curvar(plancha((s) => { s.moveTo(1.02, -.12); s.lineTo(1.2, -.52); s.quadraticCurveTo(1.26, -.62, 1.4, -.62); s.lineTo(3.72, -.62); s.quadraticCurveTo(3.96, -.6, 3.98, -.36); s.lineTo(3.98, .06); s.quadraticCurveTo(3.96, .26, 3.72, .26); s.lineTo(1.24, .2); s.closePath(); }, .03, .03), "y", .5, .4), acero));
  hojaN.add(pieza(curvar(plancha((s) => { s.moveTo(1.42, -.55); s.lineTo(3.8, -.55); s.lineTo(3.8, -.12); s.lineTo(1.34, -.12); s.closePath(); }, .1, .008), "y", -.8, .75), pulido), pieza(plancha((s) => { s.moveTo(1.3, .08); s.lineTo(3.8, .13); s.lineTo(3.8, .24); s.lineTo(1.3, .2); s.closePath(); }, .12, .03), oro));
  hojaN.add(pieza(tubo([[1.25, .06], [.6, .05], [0, 0], [-.5, .06], [-.95, .34]], (t) => .13 - .05 * t, .7), acero), tapon(.08, acero, -.95, .34, 0, .7));
  hojaN.rotation.z = 1.02; cuerpoN.rotation.z = -.12; navaja.add(cuerpoN, hojaN);
  navaja.children.forEach((g) => g.position.set(-1.75, -1.35, 0));

  // ---------- Poste ----------
  const poste = new T.Group(), lz = document.createElement("canvas"); lz.width = 512; lz.height = 512;
  const c = lz.getContext("2d"); c.fillStyle = "#efe8dc"; c.fillRect(0, 0, 512, 512);
  [["#8f1d1f", 0], ["#1f3566", 256]].forEach(([col, y0]) => { c.fillStyle = col; for (const d of [-1024, -512, 0, 512]) { c.beginPath(); c.moveTo(0, y0 + d); c.lineTo(512, y0 + d + 512); c.lineTo(512, y0 + d + 632); c.lineTo(0, y0 + d + 120); c.fill(); } });
  const franjas = new T.CanvasTexture(lz); franjas.wrapS = franjas.wrapT = T.RepeatWrapping; franjas.repeat.set(1, 1.35); franjas.colorSpace = T.SRGBColorSpace; franjas.anisotropy = 8;
  poste.add(pieza(new T.CylinderGeometry(.74, .74, 3.7, 96, 1, true), new T.MeshPhysicalMaterial({ map: franjas, roughness: .4, clearcoat: 1, clearcoatRoughness: .04 })));
  const torno = (pts, m, y, gira) => { const k = pieza(new T.LatheGeometry(pts.map(([x, yy]) => new T.Vector2(x, yy)), 96), m, 0, y); if (gira) k.rotation.x = Math.PI; poste.add(k); };
  const tapa = [[.0, -.1], [.86, -.1], [.94, -.06], [.96, 0], [.96, .2], [.92, .27], [.84, .3], [.82, .36], [.8, .46], [.68, .68], [.46, .84], [.24, .9], [.2, .94], [.2, 1.02], [0, 1.02]];
  torno(tapa, acero, 1.88); torno(tapa, acero, -1.88, true);
  const cinta = [[.955, .05], [.985, .07], [.985, .13], [.955, .15]]; torno(cinta, oro, 1.88); torno(cinta, oro, -1.88, true);
  poste.add(pieza(new T.SphereGeometry(.42, 64, 48), oro, 0, 3.24), pieza(new T.SphereGeometry(.24, 48, 32), oro, 0, -3.08));

  // Cada pieza en su soporte: el soporte sube con el recorrido; la pieza gira
  const lista = [[tijeras, .12, -.42, 1.05], [navaja, .1, -.5, 1.3], [poste, .1, .2, .98]].map(([g, x, y, k]) => { const s = new T.Group(); s.add(g); g.scale.setScalar(k); escena.add(s); return { s, g, x, y }; });
  tijeras.rotation.z = -.32;

  let ancho = 0, alto = 0, avance = 0, meta = 0, mx = 0, my = 0, px = 0, py = 0, activo = true, pedido = 0, antes = 0, t = 0;
  function medir() {
    const r = lienzo.getBoundingClientRect(); if (!r.width || (r.width === ancho && r.height === alto)) return;
    ancho = r.width; alto = r.height; ren.setSize(ancho, alto, false); camara.aspect = ancho / alto;
    camara.position.z = Math.max(17, 17 * .62 / Math.max(.42, camara.aspect)); camara.updateProjectionMatrix();
  }
  function cuadro(ahora) {
    pedido = 0; medir(); const dt = Math.min(.05, (ahora - antes) / 1000 || 0); antes = ahora;
    if (!opciones.quieto) t += dt;
    if (opciones.guion) {   // la página dice dónde van las tijeras, en pixeles del lienzo
      const d = opciones.guion(t), px1 = alto / (2 * Math.tan(Math.PI / 180 * 14) * 17), { s, g, x, y } = lista[0];
      camara.position.z = 17; lista[1].s.visible = lista[2].s.visible = false;
      px += (mx - px) * (1 - Math.exp(-dt * 7)); py += (my - py) * (1 - Math.exp(-dt * 7));
      s.position.set((d.x - ancho / 2) / px1, (alto / 2 - d.y) / px1, 0); s.scale.setScalar(d.u / px1);
      g.rotation.set((x + py * .18) * d.suelta, (y + px * .55 + Math.sin(t * .45) * .16) * d.suelta + (d.vuelta || 0), d.giro); abrir(d.abre);
      ren.render(escena, camara); if (activo) pedir(); return;
    }
    const k = opciones.quieto ? 1 : 1 - Math.exp(-dt * 7); avance += (meta - avance) * k; px += (mx - px) * k; py += (my - py) * k;
    lista.forEach(({ s, g, x, y }, i) => {
      const d = i - avance; s.visible = Math.abs(d) < .98; s.position.set(0, -d * 9.5, -Math.abs(d) * 3);
      g.rotation.x = x + py * .18 + d * .5; g.rotation.y = y + px * .55 + d * 2.4 + Math.sin(t * .45 + i) * .16;
    });
    abrir(.2 + Math.min(1, Math.abs(avance)) * .3 + Math.sin(t * .9) * .025);
    franjas.offset.y = -t * .09; ren.render(escena, camara);
    if (activo && !opciones.quieto) pedir();
  }
  const pedir = () => { pedido ||= requestAnimationFrame(cuadro); };
  new ResizeObserver(pedir).observe(lienzo); medir(); pedir();
  return {
    ir(n) { meta = n; pedir(); }, saltar(n) { meta = avance = n; pedir(); }, cursor(x, y) { mx = x; my = y; },
    ver(si) { activo = si; if (si) { antes = performance.now(); pedir(); } }
  };
};
