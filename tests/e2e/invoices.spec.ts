import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { PNG } from "pngjs";
import jsQR from "jsqr";
import { Pool } from "pg";
import { readSpaydField } from "../qr-decode";

const db = new Pool({ connectionString: process.env.DATABASE_URL });

async function invoiceCount() {
  return Number((await db.query('SELECT count(*) FROM "Invoice"')).rows[0].count);
}

async function readInvoice(id?: string) {
  const { rows } = await db.query('SELECT * FROM "Invoice" WHERE ($1::text IS NULL OR id = $1) ORDER BY "createdAt" LIMIT 1', [id ?? null]);
  if (!rows[0]) throw new Error("Testovací faktura nebyla nalezena.");
  return rows[0];
}

async function readItem(invoiceId: string) {
  return (await db.query('SELECT * FROM "InvoiceItem" WHERE "invoiceId" = $1 ORDER BY position', [invoiceId])).rows[0];
}

test.beforeEach(async () => {
  // Druhá pojistka před destruktivním resetem, nezávisle na konfiguraci runneru.
  if (!/^\/fakturka_e2e_[a-f0-9]{32}$/.test(new URL(process.env.DATABASE_URL ?? "").pathname)) {
    throw new Error("Reset je povolen jen v databázi vytvořené E2E runnerem.");
  }
  await db.query('TRUNCATE "UserProfile" CASCADE');
  await db.query('TRUNCATE "LoginThrottle", "AuthSession"');
  await db.query(`INSERT INTO "UserProfile"
    (id, "displayName", street, city, "postalCode", ico, "accountNumber", "bankCode", "updatedAt")
    VALUES ('test-profile', 'Testovací OSVČ', 'Testovací 1', 'Praha', '11000', '00000019', '2000145399', '0800', CURRENT_TIMESTAMP)`);
});
test.afterAll(async () => { await db.end(); });

async function signIn(page: Page) {
  await page.goto("/invoices/new");
  await expect(page).toHaveURL(/\/login/);
  await page.locator('[name="password"]').fill("e2e-only-password");
  await page.getByRole("button", { name: "Přihlásit se", exact: true }).click();
  await expect(page).toHaveURL(/\/invoices\/new$/);
}

async function fillInvoice(page: Page, quantity: string, unitPrice: string) {
  for (const [key, value] of Object.entries({
    clientName: "E2E odběratel", clientStreet: "Testovací 1", clientCity: "Praha",
    clientPostalCode: "11000", itemName: "Přesná konzultace", quantity, unitPrice,
  })) await page.locator(`[name="${key}"]`).fill(value);
}

async function submitInvoice(page: Page) {
  await page.getByRole("button", { name: "Vystavit fakturu", exact: true }).click();
  await expect(page).toHaveURL(/\/invoices\/(?!new$)[^/?]+$/);
  return page.url().split("/").at(-1)!;
}

function decodePng(data: Buffer) {
  const png = PNG.sync.read(data);
  const payload = jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data;
  expect(payload, "Skutečně vykreslený QR musí být čitelný").toBeTruthy();
  return payload!;
}

test("přihlášení chrání doklady, export, PDF, assety i přímé odeslání akce", async ({ page, request }) => {
  const login = await request.get("/login");
  expect(login.headers()["x-frame-options"]).toBe("DENY");
  expect(login.headers()["x-content-type-options"]).toBe("nosniff");
  expect(login.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(login.headers()["x-powered-by"]).toBeUndefined();
  for (const url of ["/invoices", "/invoices/export?ids=test", "/invoices/test/pdf", "/invoice-assets/test"]) {
    const response = await request.get(url, { maxRedirects: 0 });
    expect(response.status()).toBe(307);
    expect(response.headers().location).toContain("/login");
  }
  await page.goto("/login");
  await page.locator('[name="password"]').fill("nesprávné heslo");
  await page.getByRole("button", { name: "Přihlásit se", exact: true }).click();
  await expect(page).toHaveURL(/error=invalid/);
  await signIn(page);
  const html = await (await page.request.get("/invoices/new")).text();
  const actionName = await page.evaluate((source) => {
    const document = new DOMParser().parseFromString(source, "text/html");
    const form = document.querySelector<HTMLInputElement>('input[name="itemName"]')?.form;
    return form?.querySelector<HTMLInputElement>('input[name^="$ACTION_ID_"]')?.name;
  }, html);
  expect(actionName).toBeTruthy();
  const response = await request.post("/invoices/new", {
    multipart: {
      [actionName!]: "", clientName: "E2E odběratel", clientStreet: "Testovací 1",
      clientCity: "Praha", clientPostalCode: "11000", itemName: "Test ochrany",
      quantity: "1", unitPrice: "100",
    },
    maxRedirects: 0,
  });
  expect(response.status()).toBe(307);
  expect(response.headers().location).toContain("/login");
  expect(await invoiceCount()).toBe(0);
});

test("návrat po přihlášení zůstane lokální a odhlášení zneplatní původní cookie", async ({ page, request }) => {
  await page.goto("/login?next=%2F%5Cexample.invalid");
  await page.locator('[name="password"]').fill("e2e-only-password");
  await page.getByRole("button", { name: "Přihlásit se", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`^${new URL(page.url()).origin}/$`));
  const session = (await page.context().cookies()).find((cookie) => cookie.name === "fakturka_session");
  expect(session?.httpOnly).toBe(true);
  expect(session?.secure).toBe(true);
  await page.getByRole("button", { name: "Odhlásit se", exact: true }).first().click();
  await expect(page).toHaveURL(/\/login$/);
  const replay = await request.get("/invoices", {
    headers: { Cookie: `fakturka_session=${session!.value}` }, maxRedirects: 0,
  });
  expect(replay.status()).toBe(307);
  expect(replay.headers().location).toContain("/login");
});

for (const width of [390, 1280]) {
  test(`roční faktura z adresáře a zastavení z detailu odběratele (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await db.query(`INSERT INTO "Client"
      (id, "profileId", "fullName", street, city, "postalCode", "updatedAt")
      VALUES ('client-annual', 'test-profile', 'Jana Testovací', 'Původní 12', 'Brno', '60200', now())`);
    await signIn(page);
    await page.goto("/clients");
    await page.getByRole("link", { name: "Nová faktura pro odběratele Jana Testovací" }).click();
    await expect(page).toHaveURL(/\/invoices\/new\?clientId=client-annual$/);
    await expect(page.getByText("Jana Testovací", { exact: true })).toBeVisible();
    await expect(page.getByText("Původní 12", { exact: true })).toBeVisible();
    await expect(page.locator('[name="clientName"]')).toHaveCount(0);
    const annual = page.getByRole("checkbox", { name: "Opakovat každý rok" });
    await expect(annual).not.toBeChecked();
    await page.locator('[name="issueDate"]').fill("2040-02-29");
    await annual.check();
    await expect(page.locator('time[datetime="2041-02-28"]')).toBeVisible();
    await page.locator('[name="itemName"]').fill("Webhosting");
    await page.locator('[name="unitPrice"]').fill("1000");
    const id = await submitInvoice(page);
    const invoice = await readInvoice(id);
    expect(invoice.clientId).toBe("client-annual");
    expect(invoice.clientName).toBe("Jana Testovací");
    expect((await db.query('SELECT count(*) FROM "Client"')).rows[0].count).toBe("1");
    await expect(page.getByRole("button", { name: "Zastavit opakování" })).toBeVisible();
    await page.goto("/invoices");
    await expect(page.getByText("Roční opakování", { exact: true }).filter({ visible: true })).toBeVisible();
    await page.goto("/clients/client-annual");
    await expect(page.locator('time[datetime="2041-02-28"]')).toBeVisible();
    await page.getByRole("link", { name: `Poslední faktura ${invoice.number}` }).click();
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Zastavit opakování" }).click();
    await expect(page.getByText("Roční opakování bylo zastaveno.")).toBeVisible();
    expect(await readInvoice(id)).toEqual(invoice);
    await page.goto("/clients/client-annual");
    await expect(page.getByText("Aktivní roční opakování")).toHaveCount(0);
    await page.getByRole("link", { name: "Nová faktura", exact: true }).click();
    await expect(page.locator('[name="clientId"]')).toHaveValue("client-annual");
    await expect(annual).not.toBeChecked();
  });
}

test("roční faktura s ručně zadaným odběratelem zachová vlastní DUZP plátce", async ({ page }) => {
  await db.query(`UPDATE "UserProfile" SET "vatPayerStatus" = 'PAYER'`);
  await signIn(page);
  await fillInvoice(page, "1", "1000");
  await page.getByRole("checkbox", { name: "Opakovat každý rok" }).check();
  const date = page.locator('[name="issueDate"]');
  const supply = page.locator('[name="taxableSupplyDate"]');
  await date.fill("2040-04-15");
  await expect(supply).toHaveValue("2040-04-15");
  await supply.fill("2040-03-31");
  await date.fill("2040-04-16");
  await expect(supply).toHaveValue("2040-03-31");
  await expect(page.locator('time[datetime="2041-04-16"]')).toBeVisible();
  const id = await submitInvoice(page);
  const invoice = await readInvoice(id);
  expect(invoice.taxableSupplyDate.toISOString().slice(0, 10)).toBe("2040-03-31");
  expect(invoice.total).toBe("1210.00");
  await page.goto(`/invoices/${id}/edit`);
  await expect(page.getByRole("checkbox", { name: "Opakovat každý rok" })).toHaveCount(0);
  await db.query(`UPDATE "UserProfile" SET "vatPayerStatus" = 'NON_PAYER'`);
  await page.goto(`/invoices/${id}`);
  await expect(page.getByText("Automatické vystavování čeká kvůli změně plátcovství DPH.")).toBeVisible();
});

test("neplatný výběr odběratele neotevře prázdný formulář", async ({ page }) => {
  await signIn(page);
  for (const query of ["clientId=", "clientId=missing", "clientId=a&clientId=b"]) {
    await page.goto(`/invoices/new?${query}`);
    await expect(page.getByRole("main").getByRole("alert")).toContainText("Vybraný odběratel nebyl nalezen");
    await expect(page.getByRole("button", { name: "Vystavit fakturu" })).toHaveCount(0);
  }
});

test("náhled, uložení, editace a PDF zachovají přesné množství a stejné částky", async ({ page }, info) => {
  await signIn(page);
  await fillInvoice(page, "0,5", "0,29");
  await expect(page.getByText(/Řádek celkem:/)).toContainText("0,15");
  const id = await submitInvoice(page);
  expect((await readInvoice(id)).total.toString()).toBe("0.15");
  await page.goto(`/invoices/${id}/edit`);
  await page.locator('[name="quantity"]').fill("1,234567891");
  await page.locator('[name="unitPrice"]').fill("1000");
  await expect(page.getByText(/Řádek celkem:/)).toContainText(/1\s234,57/);
  await page.getByRole("button", { name: "Uložit změny", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/invoices/${id}\\?saved=1$`));
  await expect(page.getByRole("region", { name: "Položky faktury" })).toContainText("1,234567891");
  const item = await readItem(id);
  expect(item.quantity.toString()).toBe("1.234567891");
  expect(item.lineTotal.toString()).toBe("1234.57");
  const pdf = await page.request.get(`/invoices/${id}/pdf`);
  expect(pdf.status()).toBe(200);
  const file = info.outputPath("precision.pdf");
  fs.writeFileSync(file, await pdf.body());
  const text = execFileSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8" });
  expect(text.replace(/\s/g, "")).toContain("1,234567891");

  // Celých 18 číslic může přesáhnout šířku sloupce. Další řádek musí zůstat čitelný.
  await page.goto(`/invoices/${id}/edit`);
  await page.getByRole("button", { name: "Přidat položku", exact: true }).click();
  await page.locator('[name="itemName"]').nth(1).fill("Dlouhé přesné množství");
  await page.locator('[name="quantity"]').nth(1).fill("123456789,123456789");
  await page.locator('[name="unitPrice"]').nth(1).fill("0,01");
  await page.getByRole("button", { name: "Uložit změny", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/invoices/${id}\\?saved=1$`));
  const longPdf = await page.request.get(`/invoices/${id}/pdf`);
  expect(longPdf.status()).toBe(200);
  const longFile = info.outputPath("precision-long.pdf");
  fs.writeFileSync(longFile, await longPdf.body());
  // Pořadí obsahového streamu zachová zalomené množství pohromadě;
  // layout extrakce může mezi jeho dva řádky vložit sousední ceny.
  const longText = execFileSync("pdftotext", ["-raw", longFile, "-"], { encoding: "utf8" });
  expect(longText.replace(/\s/g, "")).toContain("123456789,123456789");
  expect(longText.replace(/\s/g, "")).toContain("1235802,46");
  execFileSync("pdftoppm", ["-f", "1", "-singlefile", "-scale-to", "1400", "-png", longFile, info.outputPath("precision-long")]);
});

test("částečná úhrada nastaví doplatek v reálném webovém i PDF QR a doplacení QR odstraní", async ({ page }, info) => {
  await signIn(page);
  await fillInvoice(page, "1", "10000");
  const id = await submitInvoice(page);
  await page.locator('[name="amount"]').fill("4000");
  await page.getByRole("button", { name: "Zaevidovat úhradu", exact: true }).click();
  await expect(page).toHaveURL(/payment=added/);
  const src = await page.getByRole("img", { name: "QR platba", exact: true }).getAttribute("src");
  const webPayload = decodePng(Buffer.from(src!.split(",")[1], "base64"));
  expect(readSpaydField(webPayload, "AM")).toBe("6000.00");
  expect(readSpaydField(webPayload, "ACC")).toBe("CZ7908000000002000145399");
  const invoice = await readInvoice(id);
  expect(readSpaydField(webPayload, "X-VS")).toBe(invoice.variableSymbol);
  const pdf = await page.request.get(`/invoices/${id}/pdf`);
  expect(pdf.status()).toBe(200);
  const file = info.outputPath("partial.pdf");
  fs.writeFileSync(file, await pdf.body());
  const prefix = info.outputPath("partial");
  execFileSync("pdftoppm", ["-f", "1", "-singlefile", "-scale-to", "1800", "-png", file, prefix]);
  const pdfPayload = decodePng(fs.readFileSync(`${prefix}.png`));
  expect(readSpaydField(pdfPayload, "AM")).toBe("6000.00");
  expect(readSpaydField(pdfPayload, "ACC")).toBe(readSpaydField(webPayload, "ACC"));
  expect(readSpaydField(pdfPayload, "X-VS")).toBe(invoice.variableSymbol);
  await page.getByRole("button", { name: "Označit jako zaplacené", exact: true }).click();
  await expect(page).toHaveURL(/paid=1/);
  await expect(page.getByRole("img", { name: "QR platba", exact: true })).toHaveCount(0);
  const paid = await readInvoice(id);
  const payments = (await db.query('SELECT amount FROM "InvoicePayment" WHERE "invoiceId" = $1', [id])).rows;
  expect(paid.status).toBe("PAID");
  expect(payments.map((payment) => Number(payment.amount).toString()).sort()).toEqual(["4000", "6000"]);
});

test("CSV náhled nic nezapíše, potvrzení zachová přesnost a opakovaný import nevytvoří duplicitu", async ({ page }) => {
  await signIn(page);
  const csv = "number;client_name;issued_on;lines__line__name;lines__line__quantity;lines__line__unit_price\n" +
    "E2E-IMPORT;E2E odběratel;2026-10-11;Importovaná práce;1,234567891;1000\n";
  async function preview() {
    await page.goto("/import");
    await page.locator('input[type="file"]').last().setInputFiles({ name: "invoices.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
    await expect(page.getByRole("button", { name: "Importovat 1", exact: true })).toBeEnabled();
  }
  await preview();
  expect(await invoiceCount()).toBe(0);
  await page.getByRole("button", { name: "Importovat 1", exact: true }).click();
  await expect(page).toHaveURL(/invoicesCreated=1/);
  const invoice = await readInvoice();
  const item = await readItem(invoice.id);
  expect(invoice.number).toBe("E2E-IMPORT");
  expect(item.quantity.toString()).toBe("1.234567891");
  expect(invoice.total.toString()).toBe("1234.57");
  await preview();
  await page.getByRole("button", { name: "Importovat 1", exact: true }).click();
  await expect(page).toHaveURL(/invoicesCreated=0&invoicesSkipped=1/);
  expect(await invoiceCount()).toBe(1);
});

test("náhled vysvětlí překročený limit a zabrání potvrzení importu", async ({ page }) => {
  await signIn(page);
  await page.goto("/import");
  const csv = "number;client_name;issued_on;lines__line__name;lines__line__quantity;lines__line__unit_price\n" +
    "LIMIT;Test;2026-11-01;Položka;1;1\n".repeat(501);
  await page.locator('input[type="file"]').last().setInputFiles({ name: "limit.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(page.getByRole("alert").filter({ hasText: "Faktura LIMIT" })).toContainText("Limit je 500 položek na fakturu");
  await expect(page.getByRole("button", { name: "Importovat 1", exact: true })).toBeDisabled();
  expect(await invoiceCount()).toBe(0);
});

test("náhled nezablokuje starší existující fakturu nad limitem", async ({ page }) => {
  await signIn(page);
  await fillInvoice(page, "1", "100");
  const id = await submitInvoice(page);
  await db.query('UPDATE "Invoice" SET number = $1 WHERE id = $2', ["LEGACY", id]);
  const before = await readInvoice(id);
  await page.goto("/import");
  const csv = "number;client_name;issued_on;lines__line__name;lines__line__quantity;lines__line__unit_price\n" +
    "LEGACY;Test;2026-11-01;Položka;1;1\n".repeat(501) +
    "NEW;Test;2026-11-01;Položka;1;50\n";
  await page.locator('input[type="file"]').last().setInputFiles({ name: "legacy.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  const submit = page.getByRole("button", { name: "Importovat 2", exact: true });
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(page).toHaveURL(/invoicesCreated=1&invoicesSkipped=1/);
  expect(await readInvoice(id)).toEqual(before);
  expect(await invoiceCount()).toBe(2);
});

test("import EUR zůstane v EUR na webu i v PDF a nevstupuje do korunových příjmů", async ({ page }, info) => {
  await signIn(page);
  const csv = "number;client_name;issued_on;currency;status;paid_on;lines__line__name;lines__line__quantity;lines__line__unit_price\n" +
    "EUR-PAID;Euro odběratel;2026-11-01;EUR;paid;2026-11-01;Euro práce;1;900\n" +
    "EUR-OPEN;Euro odběratel;2026-11-01;EUR;issued;;Euro práce;1;123\n";
  await page.goto("/import");
  await page.locator('input[type="file"]').last().setInputFiles({ name: "eur.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.getByRole("button", { name: "Importovat 2", exact: true }).click();
  await expect(page).toHaveURL(/invoicesCreated=2/);
  await page.goto("/");
  await expect(page.locator("main")).not.toContainText("900,00");
  await expect(page.locator("main")).not.toContainText("123,00");
  const invoice = (await db.query('SELECT id FROM "Invoice" WHERE number=$1', ["EUR-OPEN"])).rows[0];
  await page.goto(`/invoices/${invoice.id}`);
  await expect(page.getByRole("region", { name: "Položky faktury" })).toContainText(/123,00\s*€/);
  await expect(page.getByRole("img", { name: "QR platba", exact: true })).toHaveCount(0);
  const response = await page.request.get(`/invoices/${invoice.id}/pdf`);
  expect(response.status()).toBe(200);
  const file = info.outputPath("eur.pdf");
  fs.writeFileSync(file, await response.body());
  const text = execFileSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8" });
  expect(text).toMatch(/123,00\s*€/);
  expect(text).not.toContain("SPD*");
  expect(text).toContain("pouze pro CZK");
});
