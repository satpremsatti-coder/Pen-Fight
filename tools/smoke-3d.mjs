/* ==========================================================================
   INK CLASH — real-browser smoke test for the 3D stage
   ==========================================================================
   Why this exists
   ---------------
   The offline (happy-dom) suites all passed while the game rendered a black,
   empty board: they never ran Stage.update against a real Match.scene, so a
   crash on the first frame went unnoticed. Anything in the render path has to
   be checked with a real WebGL context. This script is that check.

   What it proves
   --------------
     1. the stage reaches ready and the board switches to the 3D view
     2. the renderer actually issues draw calls (a ready stage that draws
        nothing is the exact failure that shipped)
     3. pens are built from their real pen ids, not a stale scene.pens array
     4. the aim arrow becomes visible on a player's turn
     5. a launched shot travels and damages the opponent
     6. the page logs no errors and the frame loop stays healthy

   Usage
   -----
     node tools/smoke-3d.mjs [--url http://127.0.0.1:4173] [--chrome /path/to/chrome]

   Requires playwright-core plus any Chromium. In CI a headless Chromium with
   SwiftShader works fine (software WebGL is slow to rasterise but our own
   per-frame work is only ~1.5 ms, so the checks stay reliable).

   Exit code is 0 only when every check passes.
   ========================================================================== */

import fs from 'fs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf('--' + name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const URL_UNDER_TEST = arg('url', process.env.INK_CLASH_URL || 'http://127.0.0.1:4173');
const CHROME = arg('chrome', process.env.CHROME_PATH || undefined);

async function loadPlaywright() {
  const candidates = ['playwright-core', 'playwright'];
  // Also look next to NODE_PATH entries, so a global/scratch install works.
  for (const base of (process.env.NODE_PATH || '').split(':').filter(Boolean)) {
    candidates.push(base + '/playwright-core/index.mjs', base + '/playwright/index.mjs');
  }
  for (const p of candidates) {
    try { return await import(p); } catch (e) { /* try the next one */ }
  }
  console.error('playwright-core is not installed. Run: npm install --no-save playwright-core');
  process.exit(2);
}

const { chromium } = await loadPlaywright();

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  — ' + detail : ''));
};

const browser = await chromium.launch({
  executablePath: CHROME,
  args: [
    '--headless=new', '--no-sandbox', '--disable-dev-shm-usage',
    '--use-gl=angle', '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'
  ]
});

const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

try {
  await page.goto(URL_UNDER_TEST, { waitUntil: 'networkidle', timeout: 60000 });

  await page.evaluate(() => window.InkClash.launch({
    mode: 'solo', difficulty: 'easy', p1: 'gel', p2: 'pencil', arena: 'wood'
  }));

  await page.waitForFunction(() => {
    const s = window.InkClash.getState();
    return s.stage && s.stage.ready;
  }, { timeout: 45000 });

  /* --- 1. ready + the board really is the 3D view ------------------------ */
  const boot = await page.evaluate(() => {
    const s = window.InkClash.getState();
    return {
      ready: !!(s.stage && s.stage.ready),
      board3d: document.getElementById('board').classList.contains('is-3d'),
      stageFailed: s.stageFailed, stageError: s.stageError || null
    };
  });
  check('stage reports ready', boot.ready);
  check('board is in 3D mode', boot.board3d);
  check('stage did not fail', !boot.stageFailed, boot.stageError || 'no error');

  /* --- 2. the renderer actually draws ----------------------------------- */
  await page.waitForTimeout(1200);
  const draw = await page.evaluate(() => {
    const r = window.InkClash.getState().stage.renderer.info.render;
    return { calls: r.calls, triangles: r.triangles };
  });
  check('renderer issues draw calls', draw.calls > 0, draw.calls + ' calls');
  check('geometry is on screen', draw.triangles > 1000, draw.triangles + ' triangles');

  /* --- 3. pens come from their real ids --------------------------------- */
  const pens = await page.evaluate(() => {
    const s = window.InkClash.getState();
    return {
      bodyIds: s.match.bodies.map((b) => b.pen.id),
      models: Object.keys(s.stage.penModels || {}),
      inScene: s.stage.world3d.children.length
    };
  });
  const idsOk = pens.bodyIds.every((id) => pens.models.indexOf(id) > -1);
  check('both pens map to a loaded model', idsOk, pens.bodyIds.join(' vs '));
  check('three.js scene is populated', pens.inScene > 10, pens.inScene + ' children');

  /* --- 4. the aim arrow shows on the player's turn ---------------------- */
  /* The countdown is three seconds of game time, but a software rasteriser
     renders this scene at a few frames a second, so wall-clock is much longer
     here than on a real GPU. Our own per-frame work is ~1.7 ms, so wait on the
     state rather than on a fixed budget. */
  await page.waitForFunction(
    () => window.InkClash.getState().match.phase === 'aiming',
    { timeout: 120000 }
  );
  await page.waitForTimeout(400);
  const aim = await page.evaluate(() => {
    const st = window.InkClash.getState().stage;
    const m = window.InkClash.getState().match;
    const rug = st.rug ? st.rug.position.y : null;
    /* Drive one real frame: headless pages throttle rAF, so the match may not
       have published its aim state yet on its own. */
    m.update(0.016);
    st.update(m.scene, 0.016);
    return {
      visible: st.aimGhost.visible,
      chevron: !!(st.aimChevron && st.aimChevron.visible),
      y: st.aimGhost.position.y,
      aboveRug: rug === null ? true : st.aimGhost.position.y > rug,
      opacity: st.aimGhost.material.opacity
    };
  });
  check('aim guide ghost is visible', aim.visible, 'opacity ' + aim.opacity.toFixed(2));
  check('fire-direction chevron is shown', aim.chevron);
  check('aim guide sits above the mat', aim.aboveRug, 'y ' + aim.y.toFixed(3));

  /* The guide must be honest: the reticle has to land where the pen lands. */
  const honest = await page.evaluate(() => {
    const m = window.InkClash.getState().match;
    const body = m.bodies[0];
    const predicted = [];
    const simulated = [];
    const saved = { x: body.x, y: body.y, angle: body.angle };
    for (const power of [0.3, 0.7]) {
      m.resetRound(true);
      m.phase = 'aiming';
      m.countdown = 0;
      m.openingShot = false;
      m.isCharging = false;
      m.aimPointer = null;
      const b = m.bodies[0];
      b.angle = 0;
      m.beginCharge(0);
      m.charge = power;
      m.scene.aimBody = b;
      const guide = m.aimState();
      predicted.push(Math.round(guide.landing.x));
      simulated.push(Math.round(b.x + m.travelDistance(b, m.launchSpeed(b, power))));
    }
    void saved;
    return { predicted, simulated };
  });
  const drift = Math.max.apply(null, honest.predicted.map((p, i) => Math.abs(p - honest.simulated[i])));
  check('reticle lands where the shot lands', drift <= 2, 'drift ' + drift + 'px');

  /* --- 5. a shot travels and lands damage ------------------------------- */
  const shot = await page.evaluate(async () => {
    const m = window.InkClash.getState().match;
    const before = m.bodies[1].health;
    m.bodies[0].angle = Math.atan2(
      m.bodies[1].y - m.bodies[0].y,
      m.bodies[1].x - m.bodies[0].x
    );
    m.beginCharge(0);
    m.charge = 0.8;
    m.releaseCharge(false);
    const t0 = performance.now();
    while (m.phase !== 'aiming' && performance.now() - t0 < 20000) {
      if (m.bodies[0].x !== m.bodies[0].x) break;          // NaN guard
      await new Promise((r) => requestAnimationFrame(r));
    }
    return { before, after: m.bodies[1].health, phase: m.phase, frameErrors: m.frameErrors || 0 };
  });
  check('shot damages the opponent', shot.after < shot.before,
    shot.before + ' -> ' + Math.round(shot.after));

  /* --- 6. no errors, loop still alive ----------------------------------- */
  await page.waitForTimeout(600);
  const health = await page.evaluate(() => {
    const m = window.InkClash.getState().match;
    return { frameErrors: m.frameErrors || 0, phase: m.phase };
  });
  check('frame loop has no errors', health.frameErrors === 0, health.frameErrors + ' errors');
  check('page logged no errors', errors.length === 0,
    errors.length ? errors.slice(0, 3).join(' | ') : 'clean');
  /* --- 7. the real UI flow, not just the automation API ------------------ */
  /* Every earlier check drives window.InkClash.launch(), which skips the
     Play -> setup -> Start match path a player actually walks. A break there
     would still pass every check above. */
  const uiPage = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  try {
    await uiPage.goto(URL_UNDER_TEST, { waitUntil: 'networkidle', timeout: 60000 });
    await uiPage.waitForFunction(() => !document.getElementById('startupIntro'), { timeout: 40000 });
    await uiPage.locator('button[data-action="play"]:visible').first().click({ timeout: 15000 });
    await uiPage.waitForTimeout(700);
    for (let i = 0; i < 5; i++) {
      const done = await uiPage.evaluate(() => {
        const s = window.InkClash.getState();
        return !!(s.match && s.match.phase);
      });
      if (done) break;
      const next = uiPage.locator('#setupNext');
      if (!(await next.count())) break;
      /* Dispatch directly: on software WebGL the render loop can saturate the
         main thread, which delays Playwright's actionability handshake long
         after the click has been handled. We are testing that starting works,
         not how fast the click returns. */
      await uiPage.evaluate(() => {
        const b = document.querySelector('#setupNext');
        if (b) b.click();
      });
      await uiPage.waitForTimeout(700);
    }
    await uiPage.waitForTimeout(1500);
    const ui = await uiPage.evaluate(() => {
      const s = window.InkClash.getState();
      return {
        phase: s.match ? s.match.phase : null,
        is3d: document.getElementById('board').classList.contains('is-3d'),
        calls: s.stage && s.stage.renderer ? s.stage.renderer.info.render.calls : 0
      };
    });
    check('Play -> setup -> Start match starts a match', !!ui.phase, ui.phase || 'no match');
    check('the started match renders in 3D', ui.is3d && ui.calls > 0,
      ui.calls + ' draw calls');
  } catch (err) {
    check('the real UI flow reaches a match', false, err.message);
  }
  await uiPage.close();

  /* --- 8. no WebGL: say so, never fake a match -------------------------- */
  const noGl = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  try {
    await noGl.addInitScript(() => {
      const orig = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (t, ...a) {
        if (/webgl/i.test(t)) return null;
        return orig.call(this, t, ...a);
      };
    });
    await noGl.goto(URL_UNDER_TEST, { waitUntil: 'networkidle', timeout: 60000 });
    await noGl.waitForFunction(() => !document.getElementById('startupIntro'), { timeout: 40000 });
    await noGl.locator('button[data-action="play"]:visible').first().click({ timeout: 15000 });
    await noGl.waitForTimeout(600);
    for (let i = 0; i < 5; i++) {
      const done = await noGl.evaluate(() => !!document.querySelector('#stage3dLoading:not([hidden])'));
      if (done) break;
      const next = noGl.locator('#setupNext');
      if (!(await next.count())) break;
      await noGl.evaluate(() => {
        const b = document.querySelector('#setupNext');
        if (b) b.click();
      });
      await noGl.waitForTimeout(600);
    }
    await noGl.waitForTimeout(2000);
    const ng = await noGl.evaluate(() => {
      const s = window.InkClash.getState();
      const ld = document.getElementById('stage3dLoading');
      const cd = document.getElementById('countdown');
      return {
        match: s.match ? s.match.phase : null,
        failed: !!s.stageFailed,
        message: ld ? (ld.querySelector('.stage3d-loading__text') || {}).textContent : null,
        retry: ld ? ld.querySelector('.stage3d-loading__retry').getBoundingClientRect().width > 0 : false,
        countdownActive: cd ? (!cd.hidden && getComputedStyle(cd).opacity !== '0') : false
      };
    });
    check('without WebGL no phantom match runs', ng.match === null, 'match: ' + ng.match);
    check('without WebGL the reason is shown', ng.failed && /WebGL/i.test(ng.message || ''),
      (ng.message || 'no message').slice(0, 60));
    check('without WebGL a retry is offered', ng.retry);
    check('without WebGL no countdown ticks', !ng.countdownActive);
  } catch (err) {
    check('the no-WebGL path behaves', false, err.message);
  }
  await noGl.close();

} catch (err) {
  check('smoke test ran to completion', false, err.message);
}

await browser.close();

const failed = results.filter((r) => !r.ok).length;
console.log('\n' + (results.length - failed) + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
