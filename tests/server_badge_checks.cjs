// Can inspect deployed localhost assets; all /api requests remain intercepted.
module.exports = async ({ page, nav, assert, failures, fs }) => {
  const out = "test-results/server-badges";
  fs.mkdirSync(out, { recursive: true });
  await page.evaluate(() =>
    localStorage.setItem("smartInventory.language", "vi"),
  );
  await page.reload();
  await page.locator(".ui-status.real").first().waitFor();
  const inspect = async () =>
    page.locator(".ui-status.real").evaluateAll((nodes) =>
      nodes
        .filter((n) => n.getClientRects().length)
        .map((n) => {
          const s = getComputedStyle(n),
            b = n.getBoundingClientRect();
          const label = n.querySelector(".status-label");
          const range = document.createRange();
          if (label) range.selectNodeContents(label);
          else {
            const text = [...n.childNodes].find(
              (c) => c.nodeType === Node.TEXT_NODE && c.textContent.trim(),
            );
            range.selectNode(text);
          }
          const r = range.getBoundingClientRect();
          const props = (x) => {
            const c = getComputedStyle(x);
            return {
              tag: x.tagName,
              class: x.className,
              display: c.display,
              lineHeight: c.lineHeight,
              padding: c.padding,
              margin: c.margin,
              width: c.width,
              height: c.height,
              minHeight: c.minHeight,
              boxSizing: c.boxSizing,
              position: c.position,
              transform: c.transform,
              alignItems: c.alignItems,
              border: c.border,
              bg: c.backgroundColor,
              before: getComputedStyle(x, "::before").content,
              after: getComputedStyle(x, "::after").content,
            };
          };
          return {
            badge: props(n),
            parent: props(n.parentElement),
            children: [...n.children].map(props),
            width: b.width,
            height: b.height,
            offsetX: (r.left + r.right - b.left - b.right) / 2,
            offsetY: (r.top + r.bottom - b.top - b.bottom) / 2,
            whiteSpace: s.whiteSpace,
          };
        }),
    );
  const before = await inspect();
  if (process.env.SERVER_BADGE_BASELINE) {
    fs.writeFileSync(`${out}/before.json`, JSON.stringify(before, null, 2));
    console.log(
      "Baseline: " +
        JSON.stringify(
          before.map((n) => ({
            offsetX: n.offsetX,
            children: n.children,
            whiteSpace: n.whiteSpace,
          })),
        ),
    );
    return;
  }
  const check = async (name) => {
    const results = await inspect();
    assert(await page.locator('.ui-status').evaluateAll(nodes => nodes.every(n =>
      ['::before', '::after'].every(p => ['none', 'normal'].includes(getComputedStyle(n,p).content)) &&
      [...n.children].every(c => c.textContent.trim() && getComputedStyle(c).borderTopWidth === '0px')
    )), name + ': no duplicate pseudo icons or empty icon slots');
    for (const r of results) {
      assert(
        Math.abs(r.offsetX) < 1,
        `${name}: source label horizontal offset ${r.offsetX}`,
      );
      assert(
        Math.abs(r.offsetY) < 3,
        `${name}: source label vertical offset ${r.offsetY}`,
      );
      assert.equal(r.whiteSpace, "nowrap");
      assert(["inline-flex", "flex"].includes(r.badge.display));
      assert(
        !r.children.some((c) => c.border.split(" ")[0] !== "0px"),
        "Only badge owns border",
      );
      assert(r.width < 140, "Source badge fits its label");
    }
    const overflow = await page.evaluate(() => ({
      width: innerWidth,
      scroll: document.documentElement.scrollWidth,
      nodes: [...document.querySelectorAll("body *")]
        .filter((n) => n.getBoundingClientRect().right > innerWidth + 1)
        .slice(0, 12)
        .map((n) => [n.tagName, n.className, n.getBoundingClientRect().right]),
    }));
    assert(overflow.scroll <= overflow.width, name + JSON.stringify(overflow));
    fs.writeFileSync(`${out}/${name}.json`, JSON.stringify(results, null, 2));
    await page.screenshot({ path: `${out}/${name}.png`, fullPage: true });
  };
  for (const width of [1440, 1024, 768, 375]) {
    await page.setViewportSize({ width, height: 900 });
    for (const zoom of [1, 1.25, 1.5]) {
      await page.setViewportSize({
        width: Math.round(width / zoom),
        height: Math.round(900 / zoom),
      });
      await check(`dashboard-${width}-${zoom}`);
    }
  }
  await page.evaluate(() => (document.documentElement.style.zoom = 1));
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const [name, selector] of [['banner','.ui-status.real'], ['card','.device-card .ui-status.real'], ['list','.attention-item .ui-status.real']]) {
    const badge=page.locator(selector).first();
    await badge.screenshot({path:`${out}/badge-${name}.png`});
  }
  // Main group order uses the same DOM in both languages; navigate by stored page.
  const direct = async (route) => {
    await page.evaluate(
      (route) =>
        sessionStorage.setItem(
          "server.navigation",
          JSON.stringify({ page: route, filters: {} }),
        ),
      route,
    );
    await page.reload();
    await page.locator(".ui-status.real").first().waitFor();
  };
  for (const route of [
    "Inventory",
    "Transactions",
    "IPC Devices",
    "Environment",
    "Alarms",
    "Sync",
    "Users",
    "Roles & Permissions",
    "Settings",
  ]) {
    await direct(route);
    await check(route.replaceAll(" ", "-"));
    if (route === 'Transactions') await page.locator('table .ui-status.real').first().screenshot({path:`${out}/badge-table.png`});
  }
  await direct("Inventory");
  await page.locator(".product-details-button").first().click();
  await page.locator("dialog[open]").waitFor();
  await check("product-detail");
  await page.locator('dialog[open] .ui-status.real').first().screenshot({path:`${out}/badge-popup.png`});
  await page.locator("dialog[open] .product-modal-footer button").click();
  await page
    .locator(".inventory-product-table tbody tr")
    .first()
    .locator("td:last-child button")
    .last()
    .click();
  await page.locator("dialog[open]").waitFor();
  await page
    .locator("dialog[open] .inventory-action-choices button")
    .first()
    .click();
  await page.locator(".stock-wizard").waitFor();
  await check("product-operation");
  assert.deepEqual(failures, []);
  console.log(
    "PASS: source badge centering, one border owner, parent/child/pseudo inspection, four widths at equivalent 100/125/150% layout viewports, Server pages and product popups. Mock APIs only.",
  );
};
