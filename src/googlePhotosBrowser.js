
const path = require("path");
const fs = require("fs");
const { chromium } = require("playwright");

let context = null;

async function openGooglePhotos() {
  // Reuse the browser only if its context is still alive.
  if (context) {
    try {
      const browser = context.browser();

      if (browser && browser.isConnected()) {
        const pages = context.pages();
        const page = pages.length > 0 ? pages[0] : await context.newPage();

        await page.goto("https://photos.google.com/", {
          waitUntil: "domcontentloaded",
          timeout: 60000
        });

        return { reusedSession: true };
      }
    } catch (error) {
      console.log("Previous browser context closed. Restarting...");
    }

    context = null;
  }

  const profileDir = path.join(__dirname, "..", ".browser-profile");
  fs.mkdirSync(profileDir, { recursive: true });

  const newContext = await chromium.launchPersistentContext(profileDir, {
    headless: false,
    viewport: { width: 1440, height: 900 },
    timeout: 60000
  });

  context = newContext;

  context.on("close", () => {
    if (context === newContext) {
      context = null;
    }
  });

  const page = context.pages()[0] || await context.newPage();

  await page.goto("https://photos.google.com/", {
    waitUntil: "domcontentloaded",
    timeout: 60000
  });

  return { reusedSession: false };
}

module.exports = { openGooglePhotos };
