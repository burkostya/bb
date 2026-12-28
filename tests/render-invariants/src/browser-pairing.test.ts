import { fileURLToPath } from "node:url";
import { setExperiments, setRequireSignIn } from "@bb/db";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  createIntegrationHarness,
  type IntegrationHarness,
} from "../../integration/helpers/harness.js";

const appDist = fileURLToPath(
  new URL("../../../apps/app/dist-profiling", import.meta.url),
);
const redeemPath = "/api/v1/access/pairings/redeem";
const openSession = {
  authenticated: true,
  via: "open",
  credentialId: null,
  requireSignIn: false,
};

async function session(page: Page): Promise<unknown> {
  const response = await page.request.get("/api/v1/access/session");
  expect(response.status()).toBe(200);
  return response.json();
}

function waitForRedemption(page: Page) {
  return page.waitForResponse(
    (response) => new URL(response.url()).pathname === redeemPath,
  );
}

function pairingHeading(page: Page) {
  return page.getByRole("heading", { name: "Sign in to this bb" });
}

function invalidPairingAlert(page: Page) {
  return page
    .getByRole("alert")
    .filter({ hasText: /wrong, expired or already used/ });
}

describe("browser pairing", () => {
  let harness: IntegrationHarness;
  let browser: Browser;
  let clockOffset = 0;

  beforeAll(async () => {
    harness = await createIntegrationHarness({
      staticDir: appDist,
      builtinPlugins: [],
      accessClock: () => Date.now() + clockOffset,
    });
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => {
    try {
      await browser?.close();
    } finally {
      await harness?.cleanup();
    }
  });

  async function mintCode() {
    const response = await harness.api.access.pairings.$post();
    expect(response.status).toBe(200);
    return response.json();
  }

  async function newPage() {
    return browser.newPage({ baseURL: harness.serverUrl });
  }

  function pairingPath(code: string) {
    return `/pair#code=${encodeURIComponent(code)}`;
  }

  it("pairs an open browser on purpose without replacing an already paired session", async () => {
    const page = await newPage();
    try {
      await page.goto("/");
      expect(await session(page)).toMatchObject(openSession);

      const { code } = await mintCode();
      const redemption = waitForRedemption(page);
      await page.goto(pairingPath(code), { waitUntil: "commit" });
      expect((await redemption).status()).toBe(200);
      await page.waitForURL(new URL("/", harness.serverUrl).href);
      const response = await page.request.get("/api/v1/access/credentials");
      expect(response.status()).toBe(200);
      const { credentials } = z
        .object({
          credentials: z.array(
            z.object({
              id: z.string(),
              kind: z.string(),
              current: z.boolean(),
            }),
          ),
        })
        .parse(await response.json());
      const credential = credentials.find((item) => item.current);
      if (!credential) throw new Error("Expected a current browser credential");
      expect(credential.kind).toBe("browser");
      expect(await session(page)).toMatchObject({
        via: "credential",
        credentialId: credential.id,
        requireSignIn: false,
      });

      const fresh = await mintCode();
      await page.goto(pairingPath(fresh.code));
      await page.waitForURL(new URL("/", harness.serverUrl).href);
      expect(await session(page)).toMatchObject({
        via: "credential",
        credentialId: credential.id,
      });

      const unpaired = await newPage();
      try {
        const replay = waitForRedemption(unpaired);
        await unpaired.goto(pairingPath(code));
        expect((await replay).status()).toBe(401);
        await invalidPairingAlert(unpaired).waitFor();
        expect(new URL(unpaired.url()).hash).toBe("");
        expect(await session(unpaired)).toMatchObject(openSession);
      } finally {
        await unpaired.close();
      }
    } finally {
      await page.close();
    }
  });

  it("rejects an expired link without changing the open browser's session", async () => {
    const page = await newPage();
    try {
      const { code, expiresAt } = await mintCode();
      clockOffset = expiresAt - Date.now() + 1;
      const expired = waitForRedemption(page);
      await page.goto(pairingPath(code));
      expect((await expired).status()).toBe(401);
      await invalidPairingAlert(page).waitFor();
      expect(await session(page)).toMatchObject(openSession);
      await page.reload();
      await pairingHeading(page).waitFor();
    } finally {
      clockOffset = 0;
      await page.close();
    }
  });

  it("still offers ordinary sign-in when required", async () => {
    const page = await newPage();
    try {
      setExperiments(harness.db, { serverRoutes: true });
      setRequireSignIn(harness.db, true);
      await page.goto("/");
      await pairingHeading(page).waitFor();
      expect(await session(page)).toMatchObject({
        authenticated: false,
        requireSignIn: true,
      });

      const { code } = await mintCode();
      await page.getByRole("textbox", { name: "Pairing code" }).fill(code);
      const redemption = waitForRedemption(page);
      await page.getByRole("button", { name: "Sign in" }).click();
      expect((await redemption).status()).toBe(200);
      await pairingHeading(page).waitFor({ state: "hidden" });
      expect(await session(page)).toMatchObject({
        via: "credential",
        requireSignIn: true,
      });
    } finally {
      setRequireSignIn(harness.db, false);
      setExperiments(harness.db, { serverRoutes: false });
      await page.close();
    }
  });
});
