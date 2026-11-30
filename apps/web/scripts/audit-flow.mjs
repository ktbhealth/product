// Full golden-path drive — hydration-aware, no networkidle (vite SSE hangs it).
import { chromium } from "@playwright/test";

const BASE = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000";
const email = `flow-${Date.now()}@test.dev`;
const password = "flow-password-123";
const browser = await chromium.launch();
const ctx = await browser.newContext({ baseURL: BASE, viewport: { width: 1440, height: 900 } });
await ctx.addCookies([{ name: "ktb-locale", value: "en", url: BASE }]);
const page = await ctx.newPage();
page.on("pageerror", (e) => console.log(`PAGEERROR @ ${page.url()}: ${String(e).slice(0, 160)}`));

async function settle() {
	await page.waitForLoadState("domcontentloaded");
	// wait until React hydrated (fiber keys on a button)
	await page
		.waitForFunction(
			() => {
				const b = document.querySelector("button");
				return b && Object.keys(b).some((k) => k.startsWith("__react"));
			},
			{ timeout: 15000 },
		)
		.catch(() => console.log("WARN: hydration wait timed out"));
	await page.waitForTimeout(400);
}
async function dump(name, max = 2200) {
	await settle();
	const text = await page.locator("body").innerText();
	console.log(`\n===== ${name} — ${page.url()} =====\n${text.slice(0, max)}\n`);
}

// --- doctor sign-up ---
// Sign up through /login/doctor rather than bare better-auth: the page also
// creates the doctor profile required by the clinical portal.
await page.goto("/login/doctor");
await settle();
await page.getByRole("tab", { name: "Create account" }).click();
await page.fill("#email", email);
await page.fill("#password", password);
await page.fill("#confirm-password", password);
await page.getByRole("button", { name: "Create account" }).click();
await page
	.waitForURL(/\/(portal\/doctor|verify-email)/, { timeout: 20000 })
	.catch(() =>
		console.log(`WARN: post-signup navigation did not finish; currently at ${page.url()}`),
	);
await dump("AFTER-DOCTOR-SIGNUP", 1000);

// --- patient ---
await page.goto("/portal/doctor/patients/new");
await settle();
await page.fill("#name", "Maria Silva");
await page.fill("#age", "42");
await page.getByRole("button", { name: "Register patient" }).click();
await page.waitForTimeout(2500);
await dump("AFTER-PATIENT-SAVE", 1200);

// --- consult ---
await page.goto("/portal/doctor/consultations/new");
await settle();
// link the patient created above via the patient Select
const patientSelect = page
	.getByRole("combobox")
	.or(page.locator('[data-slot="select-trigger"]'))
	.first();
if (await patientSelect.count()) {
	await patientSelect.click();
	await page.waitForTimeout(400);
	const opt = page
		.getByRole("option", { name: /Maria Silva/i })
		.or(page.getByText("Maria Silva"))
		.first();
	if (await opt.count()) {
		await opt.click();
		console.log("linked patient: Maria Silva");
	} else console.log("WARN: patient option not found");
} else console.log("WARN: no patient select found");
await dump("CONSULT-LINKED", 800);
// The consent control is a Base UI checkbox: a `role="checkbox"` element
// plus a visually-hidden `input[type="checkbox"]` (BubbleInput). Clicking
// the hidden input does NOT toggle React state — target role=checkbox.
const consent = page.getByRole("checkbox").first();
if (await consent.count()) await consent.click();
await page.getByRole("button", { name: "Use sample" }).click();
await page.waitForTimeout(400);
const gen = page.getByRole("button", { name: /Generate anamnesis/ });
console.log("generate enabled?", await gen.isEnabled());
if (await gen.isEnabled()) {
	await gen.click();
	await page.getByRole("button", { name: "Save consultation" }).waitFor({ timeout: 15000 });
}
await dump("AFTER-GENERATE", 3500);

const save = page.getByRole("button", { name: "Save consultation" });
if (await save.count()) {
	console.log("clicking: Save consultation");
	await save.click();
	await page.getByRole("link", { name: "View consultation" }).waitFor({ timeout: 15000 });
	await dump("AFTER-SAVE-CLICK", 2500);
} else console.log("WARN: save button not found");

// --- detail page + PDF ---
const consultHref = await page
	.locator('a[href*="/portal/doctor/consultations/"]')
	.evaluateAll((els) =>
		els
			.map((e) => e.getAttribute("href"))
			.find((h) => /\/portal\/doctor\/consultations\/\d+$/.test(h ?? "")),
	);
if (consultHref) {
	await page.goto(consultHref);
	await settle();
	await dump("CONSULT-DETAIL", 3000);
	const pdf = await ctx.request.get(`/api/consultations/${consultHref.split("/").pop()}/pdf`);
	const body = await pdf.body();
	console.log(
		`PDF: ${pdf.status()} ${pdf.headers()["content-type"]} ${body.length}B ${body.slice(0, 5).toString()}`,
	);
} else console.log("WARN: no consultation detail link found");
await browser.close();
