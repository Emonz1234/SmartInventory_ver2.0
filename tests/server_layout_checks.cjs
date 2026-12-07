// Shared assertions for the Server layout audit; every API is intercepted by the harness.
module.exports = async function checkLayout({
  page,
  nav,
  assert,
  failures,
  writes,
  fs,
  fixture,
}) {
  const out = "test-results/server-layout";
  fs.mkdirSync(out, { recursive: true });
  const widths = [1440, 1024, 768, 375];
  const problems = [];
  const inspect = async (name, screenshot = true) => {
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      const result = await page.evaluate(() => {
        const issues = [];
        if (document.documentElement.scrollWidth > innerWidth)
          issues.push("document overflow");
        for (const node of document.querySelectorAll("dialog[open]")) {
          const r = node.getBoundingClientRect();
          if (
            r.left < -1 ||
            r.right > innerWidth + 1 ||
            r.top < -1 ||
            r.bottom > innerHeight + 1
          )
            issues.push("dialog outside viewport");
          if (node.scrollWidth > node.clientWidth + 1)
            issues.push("dialog horizontal overflow");
        }
        const main = document.querySelector(".navigation-content > main");
        if (main && main.getBoundingClientRect().top < 60)
          issues.push("main under topbar");
        const sidebar = document.querySelector("#server-navigation");
        if (
          innerWidth > 800 &&
          sidebar &&
          main &&
          main.getBoundingClientRect().left <
            sidebar.getBoundingClientRect().right - 1
        )
          issues.push("main under sidebar");
        for (const row of document.querySelectorAll(".inv-product-row")) {
          const wrapper = row.closest(".inventory-table-scroll");
          if (
            wrapper
              ? wrapper.getBoundingClientRect().right > innerWidth + 1
              : row.getBoundingClientRect().right > innerWidth + 1
          )
            issues.push("product table outside viewport");
        }
        return issues;
      });
      problems.push(...result.map((p) => `${name} ${width}: ${p}`));
      fs.writeFileSync(`${out}/issues.json`, JSON.stringify(problems, null, 2));
      if (screenshot)
        await page.screenshot({
          path: `${out}/${name}-${width}.png`,
          fullPage: true,
        });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  };
  const direct = async (route, filters = {}) => {
    await page.evaluate(
      ({ route, filters }) =>
        sessionStorage.setItem(
          "server.navigation",
          JSON.stringify({ page: route, filters }),
        ),
      { route, filters },
    );
    await page.reload();
    await page.locator(".page-header h1").waitFor();
    await page.waitForTimeout(180);
  };
  const closeDrawer = async () =>
    page
      .locator("dialog[open]")
      .getByRole("button", { name: /^Close/ })
      .first()
      .click();
  await page.goto(page.url().startsWith("http") ? page.url() : "about:blank");
  await page
    .getByRole("heading", { name: "Quick actions", exact: true })
    .waitFor();
  await inspect("overview");
  for (const name of [
    "Products",
    "Categories",
    "Receive / Issue",
    "Transaction history",
    "System structure",
    "Maintenance",
    "Environment overview",
    "Sensors",
    "Environmental alerts",
    "Measurement history",
    "Alerts & incidents",
    "Data synchronization",
    "Activity log",
    "Users",
    "Roles & permissions",
    "System settings",
  ]) {
    await nav(name);
    await page.waitForTimeout(180);
    await inspect(name.toLowerCase().replaceAll(/[^a-z]+/g, "-"));
  }
  for (const route of [
    "Warehouse Overview",
    "Storage Map",
    "Cabinets",
    "Racks",
  ]) {
    await direct(route);
    await inspect(route.toLowerCase().replaceAll(" ", "-"));
  }
  await direct("IPC Devices");
  await page.locator(".ipc-tree > summary .device-detail-link").first().click();
  await inspect("ipc-detail");
  await closeDrawer();
  await page.locator(".ipc-tree > summary").first().click();
  await page.locator(".cabinet-tree > summary").first().waitFor();
  await page
    .locator(".cabinet-tree > summary .device-detail-link")
    .first()
    .click();
  await inspect("cabinet-detail");
  await closeDrawer();
  await page.locator(".cabinet-tree > summary").first().click();
  await page.locator(".device-rack-row").first().click();
  await inspect("rack-detail");
  await page.locator("dialog .technical-details summary").click();
  await inspect("rack-technical");
  await closeDrawer();
  await direct("Stock Operations");
  await page
    .getByRole("combobox", { name: "Product", exact: true })
    .selectOption("1:REAL");
  for (const step of ["quantity", "location", "review"]) {
    await page
      .locator(".wizard-actions")
      .getByRole("button", { name: "Continue", exact: true })
      .click();
    if (step === "location")
      await page
        .getByRole("combobox", { name: "Transaction location", exact: true })
        .selectOption("1");
    await inspect(`stock-${step}`);
  }
  // Deliberately do not send the command; existing workflow tests cover mock writes.
  await direct("Storage Map");
  await page.locator(".position").first().click();
  await inspect("storage-detail");
  await closeDrawer();
  await direct("Inventory");
  await page.locator(".inv-product-row .product-name-link").first().click();
  await inspect("product-detail");
  await page.locator(".inv-drawer .inv-catalog summary").click();
  await inspect("product-edit");
  await page.locator(".inv-drawer .inv-catalog summary").click();
  await page
    .locator(".inv-drawer")
    .getByRole("button", { name: /Inventory adjustment/i })
    .first()
    .click();
  await inspect("product-adjust");
  for (const tab of ["Transactions", "Technical"]) {
    const button = page
      .locator(".inv-tabs")
      .getByRole("button", { name: tab, exact: true });
    if (await button.count()) {
      await button.click();
      await inspect(`product-${tab.toLowerCase()}`);
    }
  }
  await closeDrawer();
  const create = page.getByRole("button", {
    name: /Add product/,
    exact: false,
  });
  if (await create.count()) {
    await create.click();
    await inspect("product-create");
  }
  await nav("Categories");
  await page.getByRole("button", { name: /Add category/ }).click();
  await inspect("category-form");
  await page
    .locator(".category-manager form")
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await page
    .locator(".category-manager tbody")
    .getByRole("button", { name: "Edit", exact: true })
    .first()
    .click();
  await inspect("category-edit");
  await nav("Maintenance");
  for (const tab of [
    "Needs attention",
    "In maintenance",
    "Maintenance history",
  ]) {
    await page
      .locator(".settings-tabs")
      .getByRole("button", { name: tab, exact: true })
      .click();
    await inspect(`maintenance-${tab.toLowerCase().replaceAll(" ", "-")}`);
  }
  await nav("Alerts & incidents");
  await page
    .getByRole("button", { name: "View details", exact: true })
    .first()
    .click();
  await inspect("alert-detail");
  await closeDrawer();
  await nav("Sensors");
  await page
    .getByRole("button", { name: "Temperature", exact: true })
    .first()
    .click();
  await inspect("sensor-detail");
  await closeDrawer();
  await nav("Transaction history");
  await page
    .getByRole("button", { name: "Details", exact: true })
    .first()
    .click();
  await inspect("transaction-detail");
  await closeDrawer();
  await nav("Activity log");
  await page
    .getByRole("button", { name: "Details", exact: true })
    .first()
    .click();
  await page.locator("dialog .technical-details summary").click();
  await inspect("audit-detail");
  await closeDrawer();
  await nav("Users");
  await page.getByRole("button", { name: "Add user", exact: true }).click();
  await inspect("account-create");
  await page
    .locator("dialog[open]")
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await page.getByRole("button", { name: "Edit", exact: true }).first().click();
  await inspect("account-edit");
  await page
    .locator("dialog[open]")
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Delete", exact: true })
    .first()
    .click();
  await inspect("account-delete-confirm");
  await page
    .locator("dialog[open]")
    .getByRole("button", { name: "Confirm deletion", exact: true })
    .click();
  await inspect("account-password-confirm");
  await page
    .locator("dialog[open]")
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await page
    .locator("dialog[open]")
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await nav("Roles & permissions");
  await page
    .getByRole("button", { name: "Permission details", exact: true })
    .first()
    .click();
  await inspect("role-detail");
  await page
    .locator("dialog[open]")
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await page.getByRole("button", { name: "Create role", exact: true }).click();
  await inspect("role-create");
  await page
    .locator("dialog[open]")
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await page.getByRole("button", { name: "Edit", exact: true }).first().click();
  await inspect("role-edit");
  await page
    .locator("dialog[open]")
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await nav("System settings");
  for (const tab of await page.getByRole("tab").all()) {
    await tab.click();
    await inspect(
      `settings-${await tab.textContent()}`
        .toLowerCase()
        .replaceAll(/[^a-z]+/g, "-"),
    );
  }
  await page.getByRole("button", { name: "User menu", exact: true }).click();
  await inspect("user-menu");
  await page
    .getByRole("button", { name: "Account information", exact: true })
    .click();
  await inspect("account-information");
  await page
    .locator("dialog[open]")
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Active alerts", exact: true })
    .click();
  await inspect("notification-menu");
  await page.keyboard.press("Escape");
  await direct("Environment", { ui_mode: "sensors" });
  await page
    .getByRole("combobox", { name: "Sensor type", exact: true })
    .selectOption("humidity");
  await page
    .getByRole("searchbox", { name: "Search table", exact: true })
    .fill("Humidity");
  await page.waitForTimeout(10500);
  assert.equal(
    await page
      .getByRole("combobox", { name: "Sensor type", exact: true })
      .inputValue(),
    "humidity",
  );
  assert.equal(await page.getByRole("searchbox").inputValue(), "Humidity");
  if (fixture) {
    fixture("long");
    for (const route of [
      "Dashboard",
      "Inventory",
      "Categories",
      "IPC Devices",
      "Warehouse Overview",
    ]) {
      await direct(route);
      await inspect(`long-${route.toLowerCase().replaceAll(" ", "-")}`);
    }
    fixture("offline");
    await direct("Dashboard");
    await inspect("offline");
    fixture("empty");
    for (const route of [
      "Inventory",
      "Categories",
      "Environment",
      "Alarms",
      "Transactions",
      "Audit Logs",
      "Users",
      "Storage Map",
    ]) {
      await direct(route);
      await inspect(`empty-${route.toLowerCase().replaceAll(" ", "-")}`);
    }
    fixture("failure");
    await direct("Dashboard");
    await page.getByRole("alert").first().waitFor();
    await inspect("api-failure");
    fixture("loading");
    await direct("Inventory");
    await inspect("loading");
    fixture("normal");
    await direct("Dashboard");
  }
  await page.setViewportSize({ width: 375, height: 900 });
  await page
    .getByRole("button", { name: "Toggle navigation", exact: true })
    .click();
  await page.screenshot({
    path: `${out}/mobile-navigation.png`,
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Close navigation", exact: true })
    .click({ position: { x: 350, y: 200 } });
  if (fixture) {
    fixture("login");
    await page.reload();
    await page.locator("main.login form").waitFor();
    await inspect("login");
  }
  assert.deepEqual(failures, []);
  assert.deepEqual(writes, []);
  fs.writeFileSync(`${out}/issues.json`, JSON.stringify(problems, null, 2));
  assert.deepEqual(problems, []);
  console.log(
    "PASS: all menu routes, hidden routes, detail drawers, forms and account/role dialogs at 1440/1024/768/375. Screenshots:",
    out,
  );
};
