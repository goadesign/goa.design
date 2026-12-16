import { expect, test } from '@playwright/test';

// These checks exercise the built site as a visitor does, including its mobile controls.
for (const width of [390, 1440]) {
  for (const theme of ['light', 'dark']) {
    test(`${width}px ${theme}: navigate, select an example, copy docs, and switch theme`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((value) => {
        if (!localStorage.getItem('goa-theme')) localStorage.setItem('goa-theme', value);
      }, theme);
      await page.goto('/');
      const brand = page.locator('.td-navbar .navbar-brand');
      await expect(brand).toHaveAccessibleName('Goa');
      await expect(brand).toHaveAttribute('href', '/');
      await expect(brand.locator('svg')).toBeVisible();
      await expect(brand.locator('svg')).toHaveAttribute('viewBox', '0 0 82 50');
      const logo = await brand.locator('svg').boundingBox();
      expect(logo!.width / logo!.height).toBeCloseTo(82 / 50);
      expect(await brand.locator('g').first().evaluate(element => getComputedStyle(element).fill))
        .toBe(await brand.evaluate(element => getComputedStyle(element).color));
      const brandBox = await brand.boundingBox();
      expect(brandBox!.height).toBeGreaterThanOrEqual(44);
      await page.locator('.td-navbar').screenshot({ path: `.impeccable/review/header-${width}-${theme}.png` });
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Let agents reason. Let Goa generate.');
      await expect(page.locator('.home-studio__filename')).toHaveText('design/catalog.go');
      await expect(page.locator('.home-hero__actions').getByRole('link', { name: 'Build a service', exact: true })).toHaveAttribute('href', '/docs/1-goa/quickstart/');
      await expect(page.locator('.home-hero__actions').getByRole('link', { name: 'Build an AI agent', exact: true })).toHaveAttribute('href', '/docs/2-goa-ai/quickstart/');
      await expect(page.locator('#studio-tab-http')).toHaveAttribute('aria-controls', 'studio-panel-http');
      await expect(page.locator('#home-studio-file')).toHaveText('gen/http/catalog/server/encode_decode.go');
      await expect(page.locator('#studio-panel-http')).toBeVisible();
      await expect(page.locator('#studio-panel-http pre')).toContainText('goa.MergeErrors');
      await page.locator('#studio-tab-grpc').click();
      await expect(page.locator('#home-studio-file')).toHaveText('gen/grpc/catalog/pb/goagen_catalog_catalog.proto');
      await expect(page.locator('#studio-panel-grpc pre')).toContainText('rpc Lookup (.catalog.LookupRequest)');
      await page.locator('#studio-tab-mcp').click();
      await expect(page.locator('#studio-panel-mcp')).toBeVisible();
      await expect(page.locator('#studio-panel-mcp pre')).toContainText('"inputSchema"');
      await expect(page.locator('#studio-panel-http')).toBeHidden();
      await page.locator('#studio-tab-mcp').press('ArrowRight');
      await expect(page.locator('#studio-tab-agent')).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('#home-studio-file')).toHaveText('gen/catalog/agents/assistant/agent.go');
      await expect(page.locator('#studio-panel-agent pre')).toContainText('NewAssistantAgent');
      await page.locator('#studio-tab-agent').press('ArrowRight');
      await expect(page.locator('#home-studio-file')).toHaveText('gen/http/openapi3.2.yaml');
      await expect(page.locator('#studio-panel-openapi pre')).toContainText('openapi: 3.2.0');
      await page.locator('#studio-tab-http').click();
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.getByRole('button', { name: 'Copy skill install command' }).click();
      await expect(page.locator('.copy-install-status')).toHaveText('Command copied.');
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('npx skills add goadesign/goa --skill goa-service-designer');
      if (width >= 1440) {
        const homeNavBox = await brand.boundingBox();
        const homeHeroBox = await page.locator('.home-hero').boundingBox();
        const homeCmdBox = await page.locator('.home-cmd__pre').boundingBox();
        const homeStudioBox = await page.locator('.home-studio').boundingBox();
        expect(Math.abs(homeNavBox!.x - homeHeroBox!.x)).toBeLessThanOrEqual(1);
        expect(homeStudioBox!.x).toBeGreaterThan(homeCmdBox!.x + homeCmdBox!.width);
        expect(await page.locator('.home-cmd__pre').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
      await page.locator('.home-setup-btn[data-home-cmd="go"]').click();
      await expect(page.locator('.copy-install-status')).toBeEmpty();
      await expect(page.locator('#home-step1-copy')).toHaveAccessibleName('Copy Go CLI install command');
      await page.locator('#home-step1-copy').click();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('go install goa.design/goa/v3/cmd/goa@latest');
      await page.locator('.home-setup-btn[data-home-cmd="skill"]').click();
      await expect(page.locator('.copy-install-status')).toBeEmpty();
      await expect(page.locator('#home-step1-copy')).toHaveAccessibleName('Copy skill install command');
      await expect(page.getByRole('link', { name: 'Build an MCP server', exact: true })).toHaveAttribute('href', '/docs/2-goa-ai/mcp-integration/');
      await expect(page.getByRole('link', { name: 'Host a tool registry', exact: true })).toHaveAttribute('href', '/docs/2-goa-ai/registry/');
      const ecoShots = page.locator(`.home-eco .chorus-shot--${theme}`);
      await ecoShots.first().scrollIntoViewIfNeeded();
      await expect(ecoShots).toHaveCount(2);
      await expect.poll(() => ecoShots.evaluateAll(
        images => images.every(image => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0),
      )).toBe(true);
      await page.locator('.support-section').scrollIntoViewIfNeeded();
      await expect.poll(() => page.locator('.support-section img').evaluateAll(
        images => images.every(image => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0),
      )).toBe(true);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: `.impeccable/review/home-${width}-${theme}.png`, fullPage: true });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

      await page.locator('.home-hero__actions').getByRole('link', { name: 'Build a service', exact: true }).click();
      await expect(page.locator('.td-content h1')).toBeVisible();
      await expect(page.locator('.td-sidebar-nav a[aria-current="page"]')).toHaveCount(1);
      if (width < 801) {
        await page.locator('.docs-sidebar summary').click();
        await expect(page.locator('.docs-sidebar nav')).toBeVisible();
        await page.locator('.docs-sidebar summary').click();
      } else {
        await expect(page.locator('.docs-sidebar nav')).toBeVisible();
        const docsNavBox = await page.locator('.td-navbar .navbar-brand').boundingBox();
        const docsSidebarBox = await page.locator('.docs-sidebar').boundingBox();
        const docsTitleRowBox = await page.locator('.td-content .page-title-row').boundingBox();
        const docsProseBox = await page.locator('.td-content > p').first().boundingBox();
        expect(Math.abs(docsNavBox!.x - docsSidebarBox!.x)).toBeLessThanOrEqual(1);
        expect(docsProseBox!.width).toBeGreaterThan(800);
        expect(Math.abs(docsTitleRowBox!.width - docsProseBox!.width)).toBeLessThanOrEqual(1);
      }
      await page.getByRole('button', { name: 'Copy page content' }).click();
      await expect(page.getByRole('menuitem', { name: 'Copy as Markdown' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.locator('.copy-page-menu')).toBeHidden();
      await page.screenshot({ path: `.impeccable/review/docs-${width}-${theme}.png`, fullPage: false });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.getByRole('button', { name: 'Toggle dark mode' }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme === 'dark' ? 'light' : 'dark');
      await page.reload();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme === 'dark' ? 'light' : 'dark');
    });
  }
}

test('localized homes, documentation, and machine-readable outputs remain reachable', async ({ page, request }) => {
  for (const lang of ['', 'it/', 'ja/', 'fr/', 'es/']) {
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.goto(`/${lang}`);
      await expect(page.locator('.td-navbar .navbar-brand')).toHaveAttribute('href', `/${lang}`);
      await expect(page.locator('.td-navbar .navbar-brand svg')).toBeVisible();
      await expect(page.locator('h1')).not.toBeEmpty();
      await expect(page.locator('.hero-actions a').first()).toHaveAttribute('href', `/${lang}docs/1-goa/quickstart/`);
      await expect(page.locator('.home-studio__tab')).toHaveCount(5);
      await expect(page.locator(`.home-pillar__links a[href="/${lang}docs/2-goa-ai/mcp-integration/"]`)).toHaveCount(1);
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => document.documentElement.setAttribute('data-theme', value), theme);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${lang} at ${width}px ${theme}`).toBe(true);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${lang} at ${width}px`).toBe(true);
    }
    await page.goto(`/${lang}docs/2-goa-ai/mcp-integration/`);
    for (const section of ['additional-input-and-asynchronous-tasks', 'mcp-apps', 'mcp-skills']) {
      await expect(page.locator(`[id="${section}"]`)).toHaveCount(1);
    }
    for (const path of ['index.md', 'docs/', 'docs/ai-development/', 'docs/2-goa-ai/', 'docs/contributing/', 'llms.txt', 'docs/ai-development/index.md', 'docs/2-goa-ai/mcp-integration/index.md', 'docs/2-goa-ai/toolsets/index.md']) {
      const response = await request.get(`/${lang}${path}`);
      expect(response.status(), `${lang}${path}`).toBe(200);
      if (path === 'docs/ai-development/index.md') {
        expect(await response.text()).toContain('BindTo("lookup")');
      }
      if (path === 'llms.txt') {
        expect(await response.text()).toContain(`/${lang}docs/ai-development/index.md`);
      }
      if (path === 'docs/2-goa-ai/toolsets/index.md') {
        expect(await response.text()).toContain(`/${lang}docs/2-goa-ai/registry/`);
      }
      if (path === 'docs/2-goa-ai/mcp-integration/index.md') {
        const content = await response.text();
        for (const capability of ['NewJWTResourceServer', 'InputExchange', 'TaskExchange', 'ToolUI', 'SkillCatalog', 'mcp.VerifySkillFile']) {
          expect(content).toContain(capability);
        }
        expect(content).not.toContain('mcpruntime.CallerFunc(');
      }
    }
  }
});

test('search finds the shared coding-agent guide', async ({ page }) => {
  await page.goto('/docs/');
  const search = page.locator('.td-navbar input[type="search"]');
  await search.fill('coding agent');
  await search.press('Enter');
  await expect(page.locator('.td-offline-search-results')).toBeVisible();
  await expect(page.locator('.td-offline-search-results')).toContainText('Develop with a coding agent');
});

// Cloudflare reads these comments before serving HTML; they must survive the production minifier.
test('documentation exempts versioned commands from email obfuscation', async ({ request }) => {
  for (const lang of ['', 'it/', 'ja/', 'fr/', 'es/']) {
    const response = await request.get(`/${lang}docs/1-goa/quickstart/`);
    expect(response.ok()).toBe(true);
    const html = await response.text();
    expect(html).toContain('<!--/email_off-->');
    const content = html.split('<!--email_off-->')[1]?.split('<!--/email_off-->')[0];
    expect(content).toBeTruthy();
    expect(content).toContain('goa.design/goa/v3/cmd/goa@v3.35.0');
    expect(content).toContain('goa.design/clue@v1.2.6');
    expect(html.indexOf('<!--/email_off-->')).toBeLessThan(html.indexOf('<footer'));
  }
});

// Fetching HTML directly verifies that readers and crawlers receive the positioning without JavaScript.
test('source HTML and Markdown expose the ecosystem and skill without client rendering', async ({ request }) => {
  const response = await request.get('/');
  const html = await response.text();
  expect(html).toContain('One Go design compiles HTTP, gRPC, OpenAPI, MCP servers, and AI agents');
  expect(html).not.toContain('localhost:1313');
  expect(html).toContain('https://goa.design/');
  expect(html).toMatch(/<link rel="?canonical"? href="?https:\/\/goa.design\//);
  expect(html).toContain('hreflang=ja');
  expect(html).toMatch(/id=["']?workflow-title/);
  expect(html).toMatch(/id=["']?mcp/);
  expect(html).toMatch(/HTTP, gRPC (&amp;|&) JSON-RPC/);
  expect(html).toContain('npx skills add goadesign/goa --skill goa-service-designer');
  for (const [docPath, expectedIds] of [
    ['/chorus/', ['chorus-steps-title']],
    ['/docs/3-ecosystem/pulse/', ['replicated-maps', 'streaming', 'worker-pools']],
    ['/docs/3-ecosystem/clue/', ['checking-dependencies']],
    ['/it/docs/3-ecosystem/chorus/', ['coordinare-più-coding-agent', 'flusso-di-lavoro-tipico-dellagente']],
    ['/ja/docs/3-ecosystem/chorus/', ['複数のコーディングエージェントを連携させる', 'エージェントの典型的なワークフロー']],
  ] as const) {
    const docHtml = await (await request.get(docPath)).text();
    for (const id of expectedIds) {
      expect(docHtml, `${docPath}#${id}`).toContain(`id=${id}`);
    }
  }
  const schemaText = html.match(/<script type=["\']?application\/ld\+json["\']?>(.*?)<\/script>/s)?.[1];
  expect(schemaText).toBeTruthy();
  const schema = JSON.parse(schemaText!);
  expect(schema['@graph'].map((item: { name: string }) => item.name)).toEqual(['Goa', 'Goa-AI']);
  const markdown = await (await request.get('/index.md')).text();
  expect(markdown).toContain('Create MCP servers');
  expect(markdown).toContain('Host a registry');
  expect(markdown).toContain('Typed clients');
  expect(markdown).toContain('coding agent');
  expect(markdown).toContain('less code to write');
  const manifest = await (await request.get('/favicons/manifest.json')).json();
  for (const icon of manifest.icons) expect((await request.get(icon.src)).ok()).toBe(true);
  expect((await request.get('/robots.txt')).ok()).toBe(true);
});

// The Chorus page shows the screenshot matching the reader's theme, keeps the
// terminal example as selectable text, and copies the exact install command.
for (const width of [390, 1440]) {
  for (const theme of ['light', 'dark']) {
    test(`${width}px ${theme}: Chorus page example, markers, and install`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((value) => localStorage.setItem('goa-theme', value), theme);
      await page.goto('/chorus/');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your coding agents. Working as a team.');
      await expect(page.locator('.chorus-hero .highbay-roles dt')).toHaveText(['For you', 'For your agents']);
      await expect(page.locator('.chorus-swarm-card .highbay-playbook__head strong')).toHaveText('Pinned task board');
      await expect(page.locator('.chorus-hero .hero-actions a').first()).toHaveText('Get Chorus');
      await expect(page.locator('.chorus-hero .hero-actions a').first()).toHaveAttribute('href', '#install');
      await expect(page.locator('.chorus-hero .hero-actions a').nth(1)).toHaveAttribute('href', '/chorus/demo/');
      const brand = page.locator('.td-navbar .navbar-brand');
      await expect(brand).toHaveAccessibleName('Chorus');
      await expect(brand).toHaveAttribute('href', '/chorus/');
      await expect(brand.locator('svg')).toHaveAttribute('viewBox', '0 0 512 512');
      const nav = page.locator('.td-navbar .navbar-nav');
      await expect(nav.getByRole('link', { name: 'Documentation', exact: true })).toHaveAttribute('href', '/docs/3-ecosystem/chorus/');
      await expect(nav.getByRole('link', { name: 'GitHub', exact: true })).toHaveAttribute('href', 'https://github.com/goadesign/chorus');
      await expect(nav.getByRole('link', { name: 'Goa framework', exact: true })).toHaveAttribute('href', '/');
      await expect(nav.getByRole('link', { name: 'Services', exact: true })).toHaveCount(0);
      await expect(nav.getByRole('link', { name: 'AI agents', exact: true })).toHaveCount(0);
      await expect(page.locator('.td-navbar input[type="search"]')).toHaveCount(0);
      await expect(page.locator('.td-navbar .theme-toggle')).toBeVisible();
      await expect(page.locator('.chorus-pillars dt')).toHaveText(['Project swarms', '#channels & pinned plan', '@agent direct messages', 'Live dashboard (chorus ui)']);
      await expect(page.locator('.chorus-example .section-intro p')).toContainText('Invented task, real Chorus output.');
      const terminals = page.locator('.chorus-terminal');
      await expect(terminals).toHaveCount(3);
      await expect(terminals.first().locator('pre')).toContainText('$ chorus watch claude -wait 30s');
      await expect(terminals.first().locator('pre')).toContainText('#auth#1 @dana (human): @claude lead this');
      // Markers number messages in the order they were sent, so terminal order can differ.
      expect((await page.locator('.chorus-marker').allTextContents()).sort()).toEqual(['1', '2', '3', '4']);
      await expect(page.locator('.chorus-pin')).toHaveText(['1', '2', '3', '4']);
      const shot = page.locator(`.chorus-shot--${theme} img`);
      const other = page.locator(`.chorus-shot--${theme === 'light' ? 'dark' : 'light'} img`);
      await shot.scrollIntoViewIfNeeded();
      await expect(shot).toBeVisible();
      await expect(other).toBeHidden();
      await expect.poll(() => shot.evaluate(image => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0)).toBe(true);
      expect(await shot.evaluate(image => (image as HTMLImageElement).currentSrc))
        .toContain(`dashboard-${width < 601 ? 'mobile' : 'desktop'}-${theme}.webp`);
      // Every marker sits inside the screenshot it annotates.
      const frame = await page.locator('.chorus-shot').boundingBox();
      for (const pin of await page.locator('.chorus-pin').all()) {
        const box = await pin.boundingBox();
        expect(box!.x).toBeGreaterThanOrEqual(frame!.x);
        expect(box!.x + box!.width).toBeLessThanOrEqual(frame!.x + frame!.width);
        expect(box!.y).toBeGreaterThanOrEqual(frame!.y);
      }
      await expect(page.locator('.chorus-tokens dt')).toHaveText(['Waiting: model off', 'Waking up: just the news', 'Talking: a few tokens']);
      await expect(page.locator('.chorus-compare .highbay-matrix tbody tr')).toHaveCount(4);
      await expect(page.locator('.chorus-compare .highbay-matrix tbody th')).toHaveText([
        'Cross-model peers',
        'Shared task plan',
        'Waiting cost',
        'Editor & setup',
      ]);
      await expect(page.locator('.chorus-directory-badge')).toHaveAttribute(
        'href',
        'https://serverdex.io/server/io-github-goadesign-chorus?utm_source=badge',
      );
      expect(await page.locator('.chorus-directory-badge').getAttribute('rel')).toBeNull();
      await expect(page.locator(`.chorus-badge--${theme}`)).toBeVisible();
      await expect(page.locator(`.chorus-badge--${theme === 'light' ? 'dark' : 'light'}`)).toBeHidden();
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.locator('#install').getByRole('button', { name: 'Copy setup command' }).click();
      await expect(page.locator('#install .copy-install-status')).toHaveText('Command copied.');
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('brew install goadesign/tap/chorus && chorus up');
      await page.locator('.chorus-mgr-btn[data-chorus-mgr="npx"]').click();
      await page.locator('#install').getByRole('button', { name: 'Copy setup command' }).click();
      await expect(page.locator('#install .copy-install-status')).toHaveText('Command copied.');
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('npx @goadesign/chorus up');
      await page.locator('.chorus-mgr-btn[data-chorus-mgr="brew"]').click();
      if (width >= 1440) {
        const chorusStep1Box = await page.locator('#install .highbay-setup-box').boundingBox();
        const chorusStep2Box = await page.locator('#install .highbay-prompt-box').boundingBox();
        expect(Math.abs(chorusStep1Box!.y - chorusStep2Box!.y)).toBeLessThanOrEqual(1);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.evaluate(() => {
        (document.activeElement as HTMLElement | null)?.blur?.();
        window.scrollTo({ top: 0, behavior: 'instant' });
      });
      await page.screenshot({ path: `.impeccable/review/chorus-${width}-${theme}.png`, fullPage: true });
    });
  }
}

test('localized Chorus pages, docs links, and Markdown are reachable', async ({ page, request }) => {
  for (const [lang, heading, docsLabel, goaLabel] of [
    ['es', 'Tus agentes de programación. Trabajando en equipo.', 'Documentación', 'Framework Goa'],
    ['fr', 'Vos agents de code. En équipe.', 'Documentation', 'Framework Goa'],
    ['it', 'I tuoi agenti di programmazione. Al lavoro come una squadra.', 'Documentazione', 'Framework Goa'],
    ['ja', 'あなたのコーディングエージェントが、 チームとして動く。', 'ドキュメント', 'Goa フレームワーク'],
  ] as const) {
    await page.goto(`/${lang}/chorus/`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
    await expect(page.locator('.td-navbar .navbar-brand')).toHaveAttribute('href', `/${lang}/chorus/`);
    const nav = page.locator('.td-navbar .navbar-nav');
    await expect(nav.getByRole('link', { name: docsLabel, exact: true })).toHaveAttribute('href', `/${lang}/docs/3-ecosystem/chorus/`);
    await expect(nav.getByRole('link', { name: goaLabel, exact: true })).toHaveAttribute('href', `/${lang}/`);
    await expect(page.locator('.chorus-faq a').first()).toHaveAttribute('href', `/${lang}/docs/3-ecosystem/chorus/`);
    const docs = await request.get(`/${lang}/docs/3-ecosystem/chorus/`);
    expect(await docs.text()).toContain(`/${lang}/chorus/`);
  }
  const markdown = await request.get('/chorus/index.md');
  expect(markdown.ok()).toBe(true);
  const mdText = await markdown.text();
  expect(mdText).toContain('brew install goadesign/tap/chorus');
  expect(mdText).toContain('npx @goadesign/chorus up');
  expect(mdText).toContain('Invented task, real Chorus output.');
  expect(mdText).toContain('## How Chorus compares');
});

// Visitors can find the launcher from each translated landing page, then use
// the same deep link and commands in the rendered guide and Markdown copy.
for (const lang of ['', 'es/', 'fr/', 'it/', 'ja/']) {
  test(`${lang || 'en/'}Herdr launch and update instructions work across sizes and themes`, async ({ page, request }) => {
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const theme of ['light', 'dark']) {
        await page.goto(`/${lang}chorus/`);
        if (await page.locator('html').getAttribute('data-theme') !== theme) {
          await page.locator('.theme-toggle').click();
        }
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await expect(page.locator('#install .highbay-install-card__top')).toContainText('Herdr');
        await expect(page.locator('#install .highbay-install-card__top a')).toHaveAttribute('href', `/${lang}docs/3-ecosystem/chorus/`);
        await page.locator('#install .chorus-mgr-btn[data-chorus-mgr="npx"]').click({ trial: true });
        await expect(page.locator('.chorus-compare')).toContainText('chorus-launcher');
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${lang} landing ${width}px ${theme}`).toBe(true);

        await page.goto(`/${lang}docs/3-ecosystem/chorus/#herdr`);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await expect(page.locator('#herdr')).toBeVisible();
        await expect(page.locator('#herdr')).toBeInViewport();
        const article = page.locator('.td-content');
        await expect(article).toContainText('herdr-app do mod.open --name chorus-launcher');
        await expect(article).toContainText('Open Chorus team');
        await expect(article).toContainText('Chorus · auth-service');
        await expect(article).toContainText('Update & Restart');
        await expect(article).toContainText('Update & restart');
        await expect(article).toContainText('chorus setup -global');
        await expect(article).toContainText('REDIS_PASSWORD');
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${lang} guide ${width}px ${theme}`).toBe(true);
        await page.screenshot({ path: `.impeccable/review/herdr-${lang.replace('/', '') || 'en'}-${width}-${theme}.png` });
      }
    }
    for (const path of ['chorus/index.md', 'docs/3-ecosystem/chorus/index.md']) {
      const response = await request.get(`/${lang}${path}`);
      expect(response.ok()).toBe(true);
      const markdown = await response.text();
      expect(markdown).toContain('Herdr');
      expect(markdown).toContain('chorus-launcher');
      if (path.startsWith('docs/')) {
        expect(markdown).toContain('herdr-app do mod.open --name chorus-launcher');
        expect(markdown).toContain('chorus update');
        expect(markdown).toContain('{#herdr}');
        expect(markdown).toContain('Update & Restart');
        expect(markdown).toContain('Update & restart');
      }
    }
  });
}

test('interactive Chorus demo opens the shared channel and keeps drafts and sends in the browser', async ({ page }) => {
  const demo = '/chorus/demo/#swarm=auth&target=%23auth';
  const title = page.locator('#active-title');
  const stream = page.locator('#message-stream');
  const composer = page.locator('#send-text');
  const timeline = page.locator('#btn-toggle-map');
  const plan = page.locator('#plan-pane');
  const authNav = page.locator('#primary-nav [data-nav-key="channel:#auth"]');

  // The phone opens the requested channel with Timeline and Plan closed.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    // Older browsers must be able to open the demo without this built-in.
    Object.defineProperty(Object, 'groupBy', { value: undefined });
    localStorage.setItem('goa-theme', 'dark');
  });
  await page.goto(demo);
  await expect(title).toHaveAccessibleName('Channel #auth');
  await expect(page.locator('#conversation-chip')).toHaveText('#auth');
  await expect(timeline).toHaveAttribute('aria-expanded', 'false');
  await expect(plan).toBeHidden();
  await expect(page.locator('.demo-badge')).toBeHidden();
  await expect(page.getByRole('link', { name: 'Back to Chorus' })).toContainText('Chorus');
  await expect(page.locator('#composer-context-bar')).toBeHidden();
  const mobileDock = await page.locator('#composer-dock').boundingBox();
  expect(mobileDock!.y + mobileDock!.height).toBeLessThanOrEqual(844);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await timeline.click();
  await expect(page.locator('#discussion-map .map-svg')).toBeVisible();
  await page.locator('#btn-toggle-plan').click();
  await expect(plan).toBeInViewport({ ratio: 0.5 });

  // Desktop opens the same channel and can read the side-by-side Plan.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/chorus/demo/');
  await expect(page.locator('.demo-banner')).toContainText('Interactive Demo');
  await expect(title).toHaveAccessibleName('Channel #auth');
  const authCount = authNav.locator('.attention-pill');
  await expect(authCount).toHaveText('2');
  await page.getByRole('button', { name: '#auth, 2 unseen messages addressed to you' }).click();
  const oldestUnseen = page.locator('[data-message-key="#auth:4"]');
  await expect(oldestUnseen).toHaveClass(/is-selected/);
  await expect(authCount).toHaveCount(0);
  await expect(oldestUnseen).toBeInViewport({ ratio: 1 });
  await expect(page.locator('[data-focus-key="team:claude"] .is-unread')).toContainText('1 unread mention');
  const desktopDock = await page.locator('#composer-dock').boundingBox();
  expect(desktopDock!.y + desktopDock!.height).toBeLessThanOrEqual(1000);

  await page.locator('#btn-toggle-plan').click();
  await expect(plan).toContainText('single-use passkey challenges');
  const verification = plan.locator('.pin-verify-row');
  await expect(verification.locator('code')).toHaveText('go test -race ./internal/passkey/...');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await verification.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('go test -race ./internal/passkey/...');
  const resizer = plan.locator('.plan-resizer');
  await expect(resizer).toHaveAttribute('role', 'separator');
  const initialNow = Number(await resizer.getAttribute('aria-valuenow'));
  await resizer.focus();
  await page.keyboard.press('ArrowLeft');
  expect(Number(await resizer.getAttribute('aria-valuenow'))).toBeGreaterThan(initialNow);

  await page.locator('#btn-toggle-plan').click();

  // A sender opens a DM from a channel and sets Send to from the All feed.
  // The channel's draft remains recoverable across both navigation and reload.
  const channelDraft = 'Draft for #auth';
  const directDraft = 'Draft for Codex';
  const codexRow = stream.locator('[data-message-key="#auth:8"]');
  await composer.fill(channelDraft);
  await codexRow.locator('.message-sender-btn').click();
  await expect(title).toHaveAccessibleName('Direct message @codex');
  await expect(composer).toHaveValue('');
  await composer.fill(directDraft);
  await expect(stream).not.toContainText(directDraft);
  await page.locator('#nav-conversations').click();
  await expect(title).toHaveText('All conversations');
  await expect(page.locator('#btn-send')).toBeDisabled();
  await codexRow.locator('.message-sender-btn').click();
  await expect(title).toHaveText('All conversations');
  await expect(page.locator('#btn-sendto-trigger')).toContainText('@codex');
  await expect(composer).toHaveValue(directDraft);
  await codexRow.locator('.message-body').getByRole('button', { name: 'Direct message @claude' }).click();
  await expect(page.locator('#btn-sendto-trigger')).toContainText('@claude');
  await expect(composer).toHaveValue('');
  await expect(page.locator('#btn-send')).toBeDisabled();
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  await expect(page.locator('#conversation-list')).toBeVisible();
  await expect(stream).toBeHidden();
  await authNav.click();
  await expect(composer).toHaveValue(channelDraft);
  await page.reload();
  await expect(title).toHaveAccessibleName('Channel #auth');
  await expect(composer).toHaveValue(channelDraft);
  await expect(stream).not.toContainText(channelDraft);

  // Replying via reply_to without repeating @codex in the body routes to @codex and resolves .waiting-row.
  await page.locator('[data-focus-key="reply:#auth:8"]').click({ force: true });
  await expect(page.locator('#composer-context-bar')).toBeVisible();
  await composer.fill('Can we also verify expiry status code?\n\n| Case | Expected |\n| --- | --- |\n| Expired | 401 |');
  await page.locator('#btn-send').click();
  await expect(page.locator('#message-stream .waiting-row')).toBeVisible();
  await expect(page.locator('#message-stream .md-table-wrap table')).toContainText('401');
  await expect(page.locator('#message-stream .message-row').last()).toContainText('@codex', { timeout: 5000 });
  await expect(page.locator('#message-stream .message-row').last()).toContainText('Acknowledged in #auth');

  // Switching workspaces and resetting restores the sample and clears all
  // outstanding drafts without stealing focus from Reset demo.
  await timeline.click();
  await expect(page.locator('#discussion-map')).toBeHidden();
  await page.locator('#swarm-select').selectOption('chorus');
  await expect(page).toHaveURL(/#swarm=chorus/);
  await page.locator('#demo-reset').focus();
  await page.keyboard.press('Enter');
  await expect(title).toHaveAccessibleName('Channel #auth');
  await expect(page).toHaveURL(/#swarm=auth&target=%23auth$/);
  await expect(authCount).toHaveText('2');
  await expect(page.locator('#discussion-map .map-svg')).toBeVisible();
  await expect(timeline).toHaveAttribute('aria-expanded', 'true');
  await expect(plan).toBeHidden();
  await expect(composer).toHaveValue('');
  expect(await page.evaluate(() => Object.keys(sessionStorage).some((key) => key.startsWith('chorus_draft:')))).toBe(false);
  expect(await page.evaluate(() => localStorage.getItem('chorus_plan_width'))).toBeNull();
  await expect(page.locator('#message-stream')).not.toContainText('Can we also verify expiry status code?');
  expect(await page.evaluate(() => document.activeElement?.id)).toBe('demo-reset');
});

test('interactive Chorus demo reopens and answers a deferred direct question without network writes', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const escapedRequests: string[] = [];
  // The demo may load static files from the preview. All API traffic belongs to its in-memory adapter.
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin || request.method() !== 'GET' || /^\/(?:swarms|mcp|healthz|update)(?:\/|$)/.test(url.pathname)) {
      escapedRequests.push(`${request.method()} ${url.origin}${url.pathname}`);
      await route.abort();
      return;
    }
    await route.continue();
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/chorus/demo/#swarm=chorus&target=%23chorus');

  const conversation = page.locator('#dm-nav [data-nav-key="dm:codex↔dana"]');
  const question = 'Should the setup guide put the first-run steps on one page?';
  const dock = page.locator('#composer-context-bar');
  await conversation.click();
  await expect(dock).toContainText(question);
  await expect(conversation.locator('.attention-pill')).toHaveCount(0);
  await dock.getByRole('button', { name: 'Not now' }).click();
  await expect(dock).toBeHidden();
  await expect(conversation.locator('.question-pill')).toHaveText('?');
  await expect(page.locator('#question-link')).toBeVisible();

  await page.locator('#primary-nav [data-nav-key="channel:#chorus"]').click();
  await conversation.click();
  await expect(page.locator('#message-stream .message-row.is-selected')).toContainText(question);
  await expect(dock).toContainText(question);
  const answer = 'Yes, keep the first-run steps together.';
  await page.locator('#send-text').fill(answer);
  await page.locator('#btn-send').click();
  const stream = page.locator('#message-stream');
  await expect(stream).toContainText(answer);
  await expect(conversation.locator('.question-pill')).toHaveCount(0);
  await expect(page.locator('#question-link')).toBeHidden();
  await expect(stream).toContainText('Got your DM');

  await page.reload();
  await expect(page.locator('#active-title')).toHaveAccessibleName('Direct message @codex');
  await expect(stream).toContainText(question);
  await expect(stream).not.toContainText(answer);
  expect(escapedRequests).toEqual([]);
});


for (const width of [390, 1440]) {
  for (const theme of ['light', 'dark']) {
    test(`${width}px ${theme}: Highbay page contrast, 4-view studio, capabilities, and install`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((value) => localStorage.setItem('goa-theme', value), theme);
      await page.goto('/highbay/');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(
        'Agree on architecture first. Compile the system and verify every service.',
      );
      await expect(page.locator('.highbay-roles dt')).toHaveText(['For you', 'For the model']);
      await expect(page.locator('.highbay-playbook__head strong')).toHaveText(/Built-in Go playbook/);
      await expect(page.locator('.highbay-hero-actions a').first()).toHaveAttribute('href', '#install');
      await expect(page.locator('.highbay-hero-actions a').nth(1)).toHaveAttribute('href', '#views');
      const brand = page.locator('.td-navbar .navbar-brand');
      await expect(brand).toHaveAccessibleName('Highbay');
      await expect(brand).toHaveAttribute('href', '/highbay/');
      await expect(brand.locator('svg')).toHaveAttribute('viewBox', '0 0 512 512');
      const nav = page.locator('.td-navbar .navbar-nav');
      await expect(nav.getByRole('link', { name: 'Documentation', exact: true })).toHaveAttribute('href', '/docs/3-ecosystem/highbay/');
      await expect(nav.getByRole('link', { name: 'GitHub', exact: true })).toHaveAttribute('href', 'https://github.com/goadesign/highbay');
      await expect(nav.getByRole('link', { name: 'Goa framework', exact: true })).toHaveAttribute('href', '/');
      await expect(nav.getByRole('link', { name: 'Services', exact: true })).toHaveCount(0);
      await expect(page.locator('.td-navbar input[type="search"]')).toHaveCount(0);
      await expect(page.locator('.td-navbar .theme-toggle')).toBeVisible();

      // Paired Single-session vs. With Highbay contrast rows (both side labels stay available in the desktop accessibility tree).
      await expect(page.locator('.highbay-sim__pair')).toHaveCount(3);
      await expect(page.locator('.highbay-sim__cell--solo')).toHaveCount(3);
      await expect(page.locator('.highbay-sim__cell--hb')).toHaveCount(3);
      await expect(page.locator('.highbay-sim__cell--solo .highbay-sim__mob-tag').first()).toHaveText('Single-session agent');
      await expect(page.locator('.highbay-sim__cell--hb .highbay-sim__mob-tag').first()).toHaveText('With Highbay');
      expect(
        await page.locator('.highbay-sim__mob-tag').first().evaluate((el) => getComputedStyle(el).display),
      ).not.toBe('none');

      // Accessible 4-stage Discover -> Design -> Build -> Validate studio with sub-view toggles.
      const shotSelector = theme === 'dark' ? '.chorus-shot--dark img' : '.chorus-shot--light img';
      await expect(page.locator('.highbay-tablist')).toHaveAttribute('aria-orientation', width <= 960 ? 'horizontal' : 'vertical');
      await expect(page.locator('.highbay-tab__thumb')).toHaveCount(4);
      const archImg = page.locator(`.highbay-stage--proposal [data-sub-view="architecture"] ${shotSelector}`);
      await expect(archImg).toBeVisible();
      await expect(archImg).toHaveAttribute('fetchpriority', 'high');
      await expect.poll(() => archImg.evaluate(img => img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0)).toBe(true);
      await expect(page.locator(`.highbay-stage--proposal [data-sub-view="architecture"] .highbay-window__zoom.chorus-badge--${theme}`)).toBeVisible();
      await page.locator(`.highbay-stage--proposal [data-sub-view="architecture"] .highbay-window__zoom.chorus-badge--${theme}`).click({ trial: true });

      await page.locator('.highbay-stage--proposal [data-sub-target="agree"]').click();
      await expect(page.locator(`.highbay-stage--proposal [data-sub-view="agree"] ${shotSelector}`)).toBeVisible();
      await page.locator('.highbay-stage--proposal [data-sub-target="architecture"]').click();

      for (const [stage, sub] of [['request', 'request'], ['build', 'build'], ['verdict', 'approve'], ['proposal', 'architecture']] as const) {
        const tab = page.locator(`#highbay-tab-${stage}`);
        await expect(tab).toHaveAttribute('aria-controls', `highbay-panel-${stage}`);
        await tab.click();
        const img = page.locator(`.highbay-stage--${stage} [data-sub-view="${sub}"] ${shotSelector}`);
        await expect(img).toBeVisible();
        await expect.poll(() => img.evaluate(el => el instanceof HTMLImageElement && el.complete && el.naturalWidth > 0)).toBe(true);
      }
      await page.locator('#highbay-tab-verdict').click();
      await page.locator('.highbay-stage--verdict [data-sub-target="check"]').click();
      await expect(page.locator(`.highbay-stage--verdict [data-sub-view="check"] ${shotSelector}`)).toBeVisible();
      await page.locator('#highbay-tab-proposal').click();

      // Interactive causal flow & rollback Decision explorer grounded in examples/incidents.
      await expect(page.locator('.highbay-flight')).toBeVisible();
      await page.locator('.highbay-flight__step[data-flight-step="dispatch"]').click();
      await expect(page.locator('.highbay-flight__node[data-node="diff"]')).toHaveAttribute('data-state', 'active');
      await expect(page.locator('.highbay-flight__node[data-node="traces"]')).toHaveAttribute('data-state', 'active');
      await expect(page.locator('.highbay-flight__node[data-node="correlate"]')).toHaveAttribute('data-state', 'dim');
      await page.locator('.highbay-flight__step[data-flight-step="correlate"]').click();
      await expect(page.locator('.highbay-flight__node[data-node="correlate"]')).toHaveAttribute('data-state', 'active');
      await page.locator('.highbay-flight__opt[data-rollback-choice="auto"]').click();
      await expect(page.locator('#highbay-flight-gate-code')).toContainText('ChangesContainer("commander")');
      await page.locator('.highbay-flight__opt[data-rollback-choice="confirm"]').click();
      await expect(page.locator('#highbay-flight-gate-code')).toContainText('NoStructuralChange()');
      await expect(page.locator('.highbay-meter')).toContainText('27,150 lines');

      await expect(page.locator('.highbay-lane')).toHaveCount(3);
      await expect(page.locator('.highbay-lane').first().locator('pre')).toContainText('Uses(Correlator');
      await expect(page.locator('.highbay-lane').first().locator('pre')).toContainText('Decision("rollback_gate"');
      await expect(page.locator('.highbay-lane').nth(1).locator('pre')).toContainText('GetCorrelation(');
      await expect(page.locator('.highbay-lane').nth(2).locator('pre')).toContainText('TriageIncident(');
      await expect(page.getByRole('group', { name: 'Install method' })).toBeVisible();
      await expect(page.locator('#capabilities dt')).toHaveCount(4);
      await expect(page.locator('.highbay-walkthrough .section-link a')).toHaveAttribute('href', '/docs/ai-development/');
      await expect(page.locator('#compare .highbay-matrix tbody tr')).toHaveCount(4);
      await expect(page.getByRole('table')).toBeVisible();
      await expect(page.locator('.highbay-faq dt')).toHaveCount(4);
      const faqDocLink = page.locator('.highbay-faq a').first();
      await expect(faqDocLink).toBeVisible();
      await faqDocLink.focus();
      await expect(faqDocLink).toBeFocused();

      // Step 1 [Homebrew | npx | Go] switcher + Step 2 copyable prompt.
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.locator('#install').getByRole('button', { name: 'Copy setup command' }).click();
      await expect(page.locator('#install .copy-install-status')).toHaveText('Command copied.');
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('brew install goadesign/tap/highbay\nhighbay up');

      await page.locator('.highbay-mgr-btn[data-mgr="npx"]').click();
      await expect(page.locator('#highbay-setup-cmd')).toHaveText('npx @goadesign/highbay up');
      await page.locator('.highbay-mgr-btn[data-mgr="go"]').click();
      await expect(page.locator('#highbay-setup-cmd')).toContainText('github.com/goadesign/highbay/cmd/highbay@latest');
      await page.locator('.highbay-mgr-btn[data-mgr="brew"]').click();
      await expect(page.locator('#highbay-prompt-cmd')).toContainText('/highbay Build a three-service incident platform');
      if (width >= 1440) {
        const hbNavBox = await brand.boundingBox();
        const hbHeroBox = await page.locator('.highbay-hero-full').boundingBox();
        const hbCardBox = await page.locator('#install .highbay-install-card').boundingBox();
        const hbStep1Box = await page.locator('#install .highbay-setup-box').boundingBox();
        const hbStep2Box = await page.locator('#install .highbay-prompt-box').boundingBox();
        const hbH2Box = await page.locator('#highbay-showcase-title').boundingBox();
        const hbStudioBox = await page.locator('.highbay-studio').boundingBox();
        expect(Math.abs(hbNavBox!.x - hbHeroBox!.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(hbHeroBox!.x - hbCardBox!.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(hbH2Box!.x - hbStudioBox!.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(hbCardBox!.width - hbStudioBox!.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(hbStep1Box!.y - hbStep2Box!.y)).toBeLessThanOrEqual(1);
      }

      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.evaluate(() => {
        (document.activeElement as HTMLElement | null)?.blur?.();
        window.scrollTo({ top: 0, behavior: 'instant' });
      });
      await page.screenshot({ path: `.impeccable/review/highbay-${width}-${theme}.png`, fullPage: true });

      // Ecosystem guide embeds theme-matched Agree and Approve browser views without horizontal overflow.
      await page.goto('/docs/3-ecosystem/highbay/');
      const docShots = page.locator(`.highbay-doc-views ${shotSelector}`);
      await expect(docShots).toHaveCount(2);
      await expect(page.locator('.highbay-doc-views figcaption').first()).not.toBeEmpty();
      await expect(page.locator('.highbay-doc-views figcaption').nth(1)).not.toBeEmpty();
      await docShots.first().scrollIntoViewIfNeeded();
      await expect.poll(() => docShots.evaluateAll(
        imgs => imgs.every(img => img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0),
      )).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  }
}

test('localized Highbay pages, ecosystem guides, and Markdown are reachable', async ({ page, request }) => {
  for (const [lang, heading, docsLabel, goaLabel] of [
    ['es', 'Acuerda la arquitectura primero. Compila el sistema y verifica cada servicio.', 'Documentación', 'Framework Goa'],
    ['fr', 'Validez l’architecture d’abord. Compilez le système et vérifiez chaque service.', 'Documentation', 'Framework Goa'],
    ['it', 'Concorda prima l’architettura. Compila il sistema e verifica ogni servizio.', 'Documentazione', 'Framework Goa'],
    ['ja', 'まずアーキテクチャを合意し、 システムをコンパイルして全サービスを検証。', 'ドキュメント', 'Goa フレームワーク'],
  ] as const) {
    await page.goto(`/${lang}/highbay/`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
    await expect(page.locator('.td-navbar .navbar-brand')).toHaveAttribute('href', `/${lang}/highbay/`);
    const nav = page.locator('.td-navbar .navbar-nav');
    await expect(nav.getByRole('link', { name: docsLabel, exact: true })).toHaveAttribute('href', `/${lang}/docs/3-ecosystem/highbay/`);
    await expect(nav.getByRole('link', { name: goaLabel, exact: true })).toHaveAttribute('href', `/${lang}/`);
    await expect(page.locator('.highbay-walkthrough .section-link a')).toHaveAttribute('href', `/${lang}/docs/ai-development/`);
    await expect(page.locator(`.highbay-faq a[href="/${lang}/docs/3-ecosystem/highbay/#blank-and-example"]`)).toHaveCount(1);
    await expect(page.locator(`.highbay-faq a[href="/${lang}/docs/3-ecosystem/highbay/#architecture"]`)).toHaveCount(1);
    const docs = await request.get(`/${lang}/docs/3-ecosystem/highbay/`);
    expect(docs.ok()).toBe(true);
    expect(await docs.text()).toContain(`/${lang}/highbay/`);
  }
  for (const lang of ['', 'es/', 'fr/', 'it/', 'ja/']) {
    for (const path of ['highbay/index.md', 'docs/3-ecosystem/highbay/index.md']) {
      const response = await request.get(`/${lang}${path}`);
      expect(response.status(), `${lang}${path}`).toBe(200);
      const mdText = await response.text();
      expect(mdText).toContain('github.com/goadesign/highbay/cmd/highbay@latest');
      expect(mdText).toContain('](https://github.com/goadesign/highbay/blob/main/docs/POLICIES.md)');
      expect(mdText).toContain('1.27.3');
      expect(mdText).toContain('{#codegen}');
      expect(mdText).not.toContain('`example: true`');
      if (path.startsWith('docs/')) {
        expect(mdText).toContain('worked_example: true');
        expect(mdText).toContain('{#blank-and-example}');
        expect(mdText).toContain('{#workflow}');
        expect(mdText).toContain('{#checkpoints}');
        expect(mdText).toContain('{#herdr}');
        expect(mdText).toContain('{#architecture}');
      }
    }
  }
  const llms = await (await request.get('/llms.txt')).text();
  expect(llms).toContain('https://goa.design/highbay/');
  expect(llms).toContain('https://github.com/goadesign/highbay');
});
