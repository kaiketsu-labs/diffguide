// Renders the built review page with fixture scenes in a VS Code theme and screenshots it.
// Usage: npm run render -- [scene...] [--theme "<label>"] [--out <dir>] [--jobs <n>]
import { build } from 'esbuild';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism, homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'jsonc-parser';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
const option = (name) => { const at = args.indexOf(name); return at < 0 ? undefined : args.splice(at, 2)[1]; };
const out = resolve(option('--out') ?? '.render');
const themeOption = option('--theme');
const jobsOption = option('--jobs');
const jobs = Math.max(1, Number(jobsOption ?? Math.min(6, Math.floor(availableParallelism() / 2))) || 1);
await mkdir(out, { recursive: true });

const bundle = join(out, 'page.cjs');
await build({
  entryPoints: ['test/render/entry.ts'], outfile: bundle, alias: { vscode: resolve('test/fakes/vscode.ts') },
  loader: { '.md': 'text' }, bundle: true, platform: 'node', target: 'node20', format: 'cjs', logLevel: 'error',
});
const { overviewHtml, scenes } = createRequire(import.meta.url)(bundle);
const names = args.length ? args : Object.keys(scenes);
const unknown = names.filter((name) => !(name in scenes));
if (unknown.length) throw new Error(`Unknown scene: ${unknown.join(', ')}. Scenes: ${Object.keys(scenes).join(', ')}`);

const readJsonc = async (path) => parse(await readFile(path, 'utf8'));
const settingsPath = process.platform === 'darwin'
  ? join(homedir(), 'Library/Application Support/Code/User/settings.json')
  : join(homedir(), '.config/Code/User/settings.json');
const settings = existsSync(settingsPath) ? await readJsonc(settingsPath) : {};

/** Finds a theme by label in installed and built-in extensions, following its `include` chain. */
async function loadTheme(label) {
  const roots = [join(homedir(), '.vscode/extensions'), '/Applications/Visual Studio Code.app/Contents/Resources/app/extensions', '/usr/share/code/resources/app/extensions'];
  for (const root of roots.filter(existsSync)) {
    for (const entry of await readdir(root)) {
      const manifest = join(root, entry, 'package.json');
      if (!existsSync(manifest)) continue;
      const themes = (await readJsonc(manifest))?.contributes?.themes ?? [];
      const match = themes.find((theme) => (theme.label ?? theme.id) === label || theme.id === label);
      if (!match) continue;
      const colors = {};
      for (let path = join(root, entry, match.path); path;) {
        const theme = await readJsonc(path);
        for (const [key, value] of Object.entries(theme.colors ?? {})) colors[key] ??= value;
        path = theme.include ? join(dirname(path), theme.include) : undefined;
      }
      return { label, uiTheme: match.uiTheme, colors };
    }
  }
  return undefined;
}

const label = themeOption ?? settings['workbench.colorTheme'] ?? 'Dark Modern';
const theme = await loadTheme(label);
if (!theme) console.warn(`Theme "${label}" not found; rendering without theme colors.`);
const colors = theme?.colors ?? {};
const bodyClass = { 'vs': 'vscode-light', 'hc-black': 'vscode-high-contrast', 'hc-light': 'vscode-high-contrast-light' }[theme?.uiTheme] ?? 'vscode-dark';
const vars = {
  ...Object.fromEntries(Object.entries(colors).map(([key, value]) => [`--vscode-${key.replaceAll('.', '-')}`, value])),
  '--vscode-font-family': '-apple-system, BlinkMacSystemFont, sans-serif', '--vscode-font-size': '13px', '--vscode-font-weight': 'normal',
  '--vscode-editor-font-family': settings['editor.fontFamily'] ?? 'Menlo, Monaco, monospace',
  '--vscode-editor-font-size': `${settings['editor.fontSize'] ?? 12}px`,
};
const style = Object.entries(vars).map(([key, value]) => `${key}:${String(value).replaceAll('"', "'")}`).join(';');
const script = await readFile('dist/overview.js', 'utf8');

const browser = await chromium.launch();
// Each scene gets its own page from browser.newPage, which is its own isolated context, so scenes share no mouse, focus or storage.
// Scenes write only their own `<name>.posted.json` and the distinct `shot` names in their steps.
async function renderScene(name) {
  const started = performance.now();
  const scene = scenes[name];
  // The CSP blocks Playwright's injected scripts, and the page loads its script by URL; both are replaced here.
  const html = overviewHtml(scene.state, 'overview.js', undefined, undefined, scene.agentPanel ?? false)
    .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/u, '')
    .replace('<html lang="en">', `<html lang="en" style="${style}">`)
    .replace(/<body([^>]*)>/u, `<body$1 class="${bodyClass}" style="background:${colors['editor.background'] ?? '#1e1e1e'};color:${colors['editor.foreground'] ?? '#ccc'}">`)
    .replace(/<script nonce="[^"]*" src="overview.js"><\/script>/u, '');
  const page = await browser.newPage({ viewport: { width: scene.width ?? 1280, height: scene.height ?? 900 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.setContent(html);
  await page.addScriptTag({ content: `window.__posted=[];window.acquireVsCodeApi=()=>({postMessage:(m)=>window.__posted.push(m),getState:()=>(${JSON.stringify(scene.saved ?? {})}),setState:()=>{}});Object.defineProperty(navigator,'clipboard',{value:{writeText:async(t)=>{document.body.dataset.copied=t;}}});` });
  await page.addScriptTag({ content: script });
  for (const message of scene.messages) await page.evaluate((m) => window.postMessage(m, '*'), message);
  await page.waitForTimeout(300);
  const shots = [];
  for (const step of scene.steps) {
    const top = (selector) => page.evaluate((s) => document.querySelector(s)?.getBoundingClientRect().top, selector);
    const before = step.stay ? await top(step.stay) : undefined;
    const fixedBefore = step.fixed ? await top(step.fixed) : undefined;
    const pageTop = (selector) => page.evaluate((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && r.top + window.scrollY; }, selector);
    const placedBefore = step.stayInPage ? await pageTop(step.stayInPage) : undefined;
    if (step.send) await page.evaluate((m) => window.postMessage(m, '*'), step.send);
    if (step.select) await page.evaluate((selector) => { const node = document.querySelector(selector); if (node) getSelection().selectAllChildren(node); document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); }, step.select);
    if (step.drag) {
      const [from, to] = await Promise.all(step.drag.map((selector) => page.$eval(selector, (node) => { const r = node.getBoundingClientRect(); return { x: r.left, y: r.top + r.height / 2, right: r.right }; })));
      await page.mouse.move(from.x + 40, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x + 120, to.y, { steps: 5 });
      await page.mouse.up();
    }
    if (step.click) await page.click(step.click);
    if (step.grows) {
      // Menu.tsx draws synchronously, so a popup that animates carries data-starting-style right after the click.
      const grows = await page.evaluate((selector) => { document.querySelector(selector).click(); return document.querySelector('.pop[data-starting-style]') !== null; }, step.grows);
      if (!grows) errors.push(`expected the popup ${step.grows} opens to grow in through .pop`);
    }
    if (step.fill) await page.fill(...step.fill);
    if (step.press) await page.keyboard.press(step.press);
    if (step.scroll !== undefined) await page.evaluate((y) => window.scrollTo(0, y), step.scroll);
    if (step.center) await page.evaluate((selector) => document.querySelector(selector)?.scrollIntoView({ block: 'center' }), step.center);
    if (step.scrollTo) await page.evaluate((selector) => document.querySelector(selector)?.scrollIntoView({ block: 'start' }), step.scrollTo);
    if (step.focus) await page.focus(step.focus);
    if (step.hover) await page.hover(step.hover);
    await page.waitForTimeout(step.wait ?? 200);
    if (step.expect) {
      const found = await page.$(step.expect);
      const text = found ? await found.textContent() : null;
      if (!found) errors.push(`expected ${step.expect}`);
      else if (step.count !== undefined && (await page.$$(step.expect)).length !== step.count) errors.push(`expected ${step.count} of ${step.expect}, got ${(await page.$$(step.expect)).length}`);
      else if (step.text !== undefined && !text?.includes(step.text)) errors.push(`expected ${step.expect} to contain "${step.text}", got "${text?.trim()}"`);
    }
    if (step.stay) {
      const after = await top(step.stay);
      if (before === undefined || after !== before) errors.push(`expected ${step.stay} to stay at ${before}, got ${after}`);
    }
    if (step.fixed) {
      const after = await top(step.fixed);
      if (fixedBefore === undefined || after === undefined || Math.abs(after - fixedBefore) > 0.5) errors.push(`expected ${step.fixed} to hold its place on screen at ${fixedBefore}, got ${after}`);
    }
    if (step.stayInPage) {
      const after = await pageTop(step.stayInPage);
      if (placedBefore === undefined || after === undefined || Math.abs(after - placedBefore) > 0.5) errors.push(`expected ${step.stayInPage} to keep its place in the page at ${placedBefore}, got ${after}`);
    }
    if (step.below) {
      const [lower, upper] = await page.evaluate(([a, b]) => [document.querySelector(a)?.getBoundingClientRect().top, document.querySelector(b)?.getBoundingClientRect().bottom], step.below);
      if (lower === undefined || upper === undefined || lower < upper) errors.push(`expected ${step.below[0]} (top ${lower}) below ${step.below[1]} (bottom ${upper})`);
    }
    if (step.after) {
      const [left, right] = await page.evaluate(([a, b]) => [document.querySelector(a)?.getBoundingClientRect().left, document.querySelector(b)?.getBoundingClientRect().right], step.after);
      if (left === undefined || right === undefined || left < right) errors.push(`expected ${step.after[0]} (left ${left}) after ${step.after[1]} (right ${right})`);
    }
    if (step.next) {
      const [left, right] = await page.evaluate(([a, b]) => [document.querySelector(a)?.getBoundingClientRect().left, document.querySelector(b)?.getBoundingClientRect().right], step.next);
      if (left === undefined || right === undefined || left < right || left - right > step.next[2]) errors.push(`expected ${step.next[0]} (left ${left}) within ${step.next[2]} px after ${step.next[1]} (right ${right})`);
    }
    if (step.inside) {
      // Measures a's contents, not its box, so text that spills out of a shrunken box counts.
      const [inner, outer] = await page.evaluate(([a, b]) => {
        const node = document.querySelector(a);
        const range = document.createRange();
        if (node) range.selectNodeContents(node);
        const box = (r) => r && { left: r.left, right: r.right };
        return [node ? box(range.getBoundingClientRect()) : undefined, box(document.querySelector(b)?.getBoundingClientRect())];
      }, step.inside);
      if (!inner || !outer || inner.left < outer.left - 1 || inner.right > outer.right + 1) errors.push(`expected ${step.inside[0]} (${inner?.left}-${inner?.right}) inside ${step.inside[1]} (${outer?.left}-${outer?.right})`);
    }
    if (step.flush) {
      const [a, b] = await page.evaluate((selectors) => selectors.slice(0, 2).map((s) => document.querySelector(s)?.getBoundingClientRect().right), step.flush);
      if (a === undefined || b === undefined || Math.abs(a - b) > step.flush[2]) errors.push(`expected ${step.flush[0]} (right ${a}) to end within ${step.flush[2]} px of ${step.flush[1]} (right ${b})`);
    }
    if (step.same) {
      const [a, b] = await page.evaluate(([x, y, property]) => [x, y].map((s) => { const found = document.querySelector(s); return found ? getComputedStyle(found).getPropertyValue(property) : undefined; }), step.same);
      if (a === undefined || a !== b) errors.push(`expected ${step.same[0]} and ${step.same[1]} to share ${step.same[2]}, got ${a} and ${b}`);
    }
    if (step.differs) {
      const [a, b] = await page.evaluate(([x, y, property]) => [x, y].map((s) => { const found = document.querySelector(s); return found ? getComputedStyle(found).getPropertyValue(property) : undefined; }), step.differs);
      if (a === undefined || b === undefined || a === b) errors.push(`expected ${step.differs[0]} and ${step.differs[1]} to differ in ${step.differs[2]}, got ${a} and ${b}`);
    }
    if (step.apart) {
      const gaps = await page.evaluate(([selector]) => { const rects = [...document.querySelectorAll(selector)].filter((node) => node.getClientRects().length).map((node) => node.getBoundingClientRect()); return rects.slice(1).map((rect, index) => rect.top - rects[index].bottom); }, step.apart);
      if (gaps.length === 0 || gaps.some((gap) => gap < step.apart[1])) errors.push(`expected ${step.apart[0]} to be at least two rows, each ${step.apart[1]} px below the one before, got gaps [${gaps.join(', ')}]`);
    }
    if (step.single) {
      const worst = await page.evaluate(([rows, filled]) => Math.max(0, ...[...document.querySelectorAll(rows)].filter((row) => row.getClientRects().length).map((row) => [...row.querySelectorAll(filled)].length)), step.single);
      if (worst > 1) errors.push(`expected at most one ${step.single[1]} in a ${step.single[0]} row, got ${worst}`);
    }
    if (step.tallest) {
      const height = await page.evaluate((s) => document.querySelector(s)?.getBoundingClientRect().height, step.tallest[0]);
      if (height === undefined || height > step.tallest[1]) errors.push(`expected ${step.tallest[0]} at most ${step.tallest[1]} px tall, got ${height}`);
    }
    if (step.css) {
      const value = await page.evaluate(([selector, pseudo, property]) => { const found = document.querySelector(selector); return found ? getComputedStyle(found, pseudo).getPropertyValue(property) : 'no such element'; }, step.css);
      if (value !== step.css[3]) errors.push(`expected ${step.css[0]} ${step.css[1]} ${step.css[2]} to be ${step.css[3]}, got ${value}`);
    }
    if (step.level) {
      const [a, b] = await page.evaluate((selectors) => selectors.map((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && r.top + r.height / 2; }), step.level);
      if (a === undefined || b === undefined || Math.abs(a - b) > 4) errors.push(`expected ${step.level[0]} (middle ${a}) level with ${step.level[1]} (middle ${b})`);
    }
    if (step.topmost) {
      // A box an ancestor clips still has its full size, so ask what the user would hit at its middle.
      const hit = await page.evaluate((selector) => { const found = document.querySelector(selector); const r = found?.getBoundingClientRect(); const top = r && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return found && top ? found.contains(top) : undefined; }, step.topmost);
      if (!hit) errors.push(`expected ${step.topmost} on top at its middle, so nothing covers or clips it`);
    }
    if (step.onScreen) {
      const box = await page.evaluate((selector) => { const r = document.querySelector(selector)?.getBoundingClientRect(); return r && { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: window.innerHeight, width: window.innerWidth }; }, step.onScreen);
      if (!box || box.top < 0 || box.left < 0 || box.bottom > box.height + 0.5 || box.right > box.width + 0.5) errors.push(`expected ${step.onScreen} on screen, got ${JSON.stringify(box)}`);
    }
    if (step.centered) {
      const [a, b] = await page.evaluate((selectors) => selectors.map((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && r.left + r.width / 2; }), step.centered);
      if (a === undefined || b === undefined || Math.abs(a - b) > 1) errors.push(`expected ${step.centered[0]} (center ${a}) centered on ${step.centered[1]} (center ${b})`);
    }
    if (step.leftFlush) {
      const [a, b] = await page.evaluate((selectors) => selectors.map((s) => document.querySelector(s)?.getBoundingClientRect().left), step.leftFlush.slice(0, 2));
      if (a === undefined || b === undefined || Math.abs(a - b) > step.leftFlush[2]) errors.push(`expected ${step.leftFlush[0]} (left ${a}) to line up with ${step.leftFlush[1]} (left ${b})`);
    }
    if (step.room) {
      const [inner, outer] = await page.evaluate((selectors) => selectors.map((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && { top: r.top, bottom: r.bottom }; }), step.room.slice(0, 2));
      if (!inner || !outer || inner.top - outer.top < step.room[2] || outer.bottom - inner.bottom < step.room[2]) errors.push(`expected ${step.room[0]} (${inner?.top}-${inner?.bottom}) inside ${step.room[1]} (${outer?.top}-${outer?.bottom}) with at least ${step.room[2]} px above and below`);
    }
    if (step.reachesBottom) {
      const [bottom, height] = await page.evaluate((selector) => [document.querySelector(selector)?.getBoundingClientRect().bottom, window.innerHeight], step.reachesBottom);
      if (bottom === undefined || Math.abs(bottom - height) > 0.5) errors.push(`expected ${step.reachesBottom} to end at the window's bottom (${height} px), got ${bottom}`);
    }
    if (step.noScroll) {
      const [wide, shown] = await page.evaluate((selector) => { const node = selector === true ? document.documentElement : document.querySelector(selector); return node ? [node.scrollWidth, node.clientWidth] : [Infinity, 0]; }, step.noScroll);
      if (wide > shown) errors.push(`expected no sideways scroll in ${step.noScroll === true ? 'the page' : step.noScroll}, but it is ${wide} px wide in ${shown} px`);
    }
    if (step.baseline) {
      // A zero-size inline-block sits on the text baseline, so its bottom edge is where the text's letters rest.
      const [a, b] = await page.evaluate((selectors) => selectors.map((s) => {
        const node = document.querySelector(s);
        if (!node) return undefined;
        const probe = document.createElement('span');
        probe.style.cssText = 'display:inline-block;width:0;height:0';
        node.append(probe);
        const bottom = probe.getBoundingClientRect().bottom;
        probe.remove();
        return bottom;
      }), step.baseline);
      if (a === undefined || b === undefined || Math.abs(a - b) > 1) errors.push(`expected ${step.baseline[0]} (baseline ${a}) on one baseline with ${step.baseline[1]} (baseline ${b})`);
    }
    if (step.highlight) {
      const text = await page.evaluate((name) => [...(CSS.highlights.get(name) ?? [])].filter((range) => range.startContainer.isConnected).map((range) => range.toString()).join('|'), step.highlight[0]);
      if (text !== step.highlight[1]) errors.push(`expected highlight ${step.highlight[0]} to mark "${step.highlight[1]}", got "${text}"`);
    }
    if (step.value) {
      const value = await page.evaluate((selector) => document.querySelector(selector)?.value, step.value[0]);
      if (value !== step.value[1]) errors.push(`expected ${step.value[0]} to hold "${step.value[1]}", got "${value}"`);
    }
    if (step.absent && await page.$(step.absent)) errors.push(`expected no ${step.absent}`);
    if (step.shot) { await page.screenshot({ path: join(out, step.shot), fullPage: step.full === true }); shots.push(join(out, step.shot)); }
  }
  // Every scene: no element shows the same icon twice in a row.
  const doubled = await page.evaluate(() => [...document.querySelectorAll('svg')].filter((svg) => { const before = svg.previousElementSibling; return before?.tagName.toLowerCase() === 'svg' && before.outerHTML === svg.outerHTML && svg.getClientRects().length > 0; }).map((svg) => { const parent = svg.parentElement; return `${parent?.tagName.toLowerCase()}${parent?.className && typeof parent.className === 'string' ? '.' + parent.className.trim().split(/\s+/).join('.') : ''} "${parent?.textContent?.trim().slice(0, 30)}"`; }));
  if (doubled.length) errors.push(`expected each icon once, got doubled icons in ${[...new Set(doubled)].slice(0, 5).join(', ')}`);
  // Every scene: a separator dot needs text right after it on its line, or it dangles.
  const dangling = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((node) => node.children.length === 0 && node.getClientRects().length > 0 && /(^|\s)·$/u.test(node.textContent?.trim() ?? '')).filter((node) => {
    const dot = node.getBoundingClientRect();
    const scope = node.parentElement?.parentElement ?? document.body;
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    walker.currentNode = node.lastChild ?? node;
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (!text.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(text);
      const box = [...range.getClientRects()].find((rect) => rect.width > 0);
      if (!box) continue;
      return Math.abs(box.top - dot.top) > 4 || box.left - dot.right > 24;
    }
    return true;
  }).map((node) => `${node.tagName.toLowerCase()}${node.className && typeof node.className === 'string' ? '.' + node.className.trim().split(/\s+/).join('.') : ''} "${node.parentElement?.textContent?.trim().slice(0, 30)}"`));
  if (dangling.length) errors.push(`expected no dangling separator dot, got ${[...new Set(dangling)].slice(0, 5).join(', ')}`);
  // Every scene: no text in capitals by CSS, so headings read in sentence case.
  const capitals = await page.evaluate(() => [...document.querySelectorAll('*')].filter((node) => getComputedStyle(node).textTransform === 'uppercase' && node.textContent?.trim()).map((node) => `${node.tagName.toLowerCase()}${node.id ? '#' + node.id : ''}${node.className && typeof node.className === 'string' ? '.' + node.className.trim().split(/\s+/).join('.') : ''}`));
  if (capitals.length) errors.push(`expected no uppercase text, got ${[...new Set(capitals)].slice(0, 5).join(', ')}`);
  await writeFile(join(out, `${name}.posted.json`), JSON.stringify(await page.evaluate(() => window.__posted), null, 1));
  await page.close();
  const elapsed = performance.now() - started;
  return { name, elapsed, failed: errors.length > 0, report: `${name}: ${shots.join(', ')} (${(elapsed / 1000).toFixed(1)} s)${errors.length ? `\n  page errors:\n  ${errors.join('\n  ')}` : ''}` };
}

const results = new Array(names.length);
let next = 0;
let printed = 0;
const started = performance.now();
async function worker() {
  while (next < names.length) {
    const at = next++;
    results[at] = await renderScene(names[at]);
    while (results[printed]) console.log(results[printed++].report);
  }
}
await Promise.all(Array.from({ length: Math.min(jobs, names.length) }, worker));
await browser.close();
const failed = results.some((result) => result.failed);
const slowest = [...results].sort((a, b) => b.elapsed - a.elapsed).slice(0, 5).map((result) => `${result.name} ${(result.elapsed / 1000).toFixed(1)} s`);
console.log(`${names.length} scenes, ${jobs} jobs, ${((performance.now() - started) / 1000).toFixed(1)} s total`);
console.log(`slowest: ${slowest.join(', ')}`);
console.log(`theme: ${theme ? label : 'none'}`);
process.exitCode = failed ? 1 : 0;
