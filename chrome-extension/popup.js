
const scanButton = document.getElementById("scan");
const result = document.getElementById("result");

const API = "http://127.0.0.1:4317";

let currentTabId = null;
let scanning = false;

scanButton.textContent = "Start Full Library Scan";

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function getPageState() {
  const response = await chrome.scripting.executeScript({
    target: { tabId: currentTabId },
    func: () => {
      const s = window.__photoScan;

      if (!s) return null;

      return {
        count: s.count,
        scrolls: s.scrolls,
        running: s.running,
        status: s.status,
        pending: s.pending.slice(0, 200)
      };
    }
  });

  return response[0]?.result;
}

async function acknowledgeBatch(count) {
  await chrome.scripting.executeScript({
    target: { tabId: currentTabId },
    args: [count],
    func: (count) => {
      const s = window.__photoScan;

      if (s) {
        s.pending.splice(0, count);
      }
    }
  });
}

async function startPageScan(scanId) {
  await chrome.scripting.executeScript({
    target: { tabId: currentTabId },
    args: [scanId],

    func: (scanId) => {
      if (window.__photoScan?.running) return;

      const state = {
        scanId,
        running: true,
        count: 0,
        scrolls: 0,
        status: "Scanning",
        seen: new Set(),
        pending: []
      };

      window.__photoScan = state;

      const sleep = ms =>
        new Promise(resolve => setTimeout(resolve, ms));

      function findScrollContainer() {
        const elements = document.querySelectorAll("*");

        let best = document.scrollingElement;
        let bestScore = 0;

        for (const el of elements) {
          const style = getComputedStyle(el);

          if (!["auto", "scroll"].includes(style.overflowY)) {
            continue;
          }

          if (el.scrollHeight <= el.clientHeight + 100) {
            continue;
          }

          const rect = el.getBoundingClientRect();
          const score = rect.width * rect.height;

          if (score > bestScore) {
            best = el;
            bestScore = score;
          }
        }

        return best;
      }

      const container = findScrollContainer();
      container.scrollTop = 0;

      function collectImages() {
        const elements = document.querySelectorAll("*");

        for (const el of elements) {
          const rect = el.getBoundingClientRect();

          if (rect.width < 60 || rect.height < 60) continue;

          if (
            rect.bottom < 0 ||
            rect.top > window.innerHeight ||
            rect.right < 0 ||
            rect.left > window.innerWidth
          ) {
            continue;
          }

          let imageUrl = "";

          if (el.tagName === "IMG") {
            imageUrl = el.currentSrc || el.src;
          } else {
            const bg = getComputedStyle(el).backgroundImage;
            const match = bg.match(/url\(["']?(.*?)["']?\)/);

            if (match) imageUrl = match[1];
          }

          if (
            imageUrl &&
            imageUrl.startsWith("https://") &&
            !state.seen.has(imageUrl)
          ) {
            state.seen.add(imageUrl);
            state.pending.push(imageUrl);
          }
        }

        state.count = state.seen.size;
      }

      (async () => {
        let noMovementCount = 0;

        await sleep(1500);

        while (state.running) {
          collectImages();

          const previousPosition = container.scrollTop;

          container.scrollBy({
            top: Math.max(200, container.clientHeight * 0.7),
            behavior: "instant"
          });

          state.scrolls++;

          await sleep(1500);

          if (container.scrollTop <= previousPosition + 1) {
            noMovementCount++;
          } else {
            noMovementCount = 0;
          }

          if (noMovementCount >= 6) {
            collectImages();
            state.status = "Reached apparent end";
            state.running = false;
          }
        }

        if (state.status === "Scanning") {
          state.status = "Stopped";
        }
      })().catch(error => {
        state.running = false;
        state.status = "Error: " + error.message;
      });
    }
  });
}

scanButton.addEventListener("click", async () => {
  if (scanning) return;

  scanning = true;
  scanButton.disabled = true;

  try {
    // Confirm that the backend is available.
    const healthResponse = await fetch(`${API}/api/health`);

    if (!healthResponse.ok) {
      throw new Error("Backend health check failed");
    }

    const health = await healthResponse.json();

    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true
    });

    if (!tab?.url?.startsWith("https://photos.google.com/")) {
      throw new Error("Please open Google Photos first.");
    }

    currentTabId = tab.id;

    const scanId = crypto.randomUUID();

    let uploaded = 0;
    let added = 0;
    let finalStatus = "Scanning";

    await startPageScan(scanId);

    result.textContent =
      "Scan started!\n\n" +
      "Existing inventory: " + health.totalPhotos;

    let stopButton = document.getElementById("stopScan");

    if (!stopButton) {
      stopButton = document.createElement("button");
      stopButton.id = "stopScan";
      stopButton.textContent = "Stop Scan";
      stopButton.style.marginTop = "10px";
      stopButton.style.background = "#d93025";
      stopButton.style.color = "white";
      stopButton.style.padding = "10px";
      stopButton.style.width = "100%";
      result.after(stopButton);
    }

    stopButton.onclick = async () => {
      await chrome.scripting.executeScript({
        target: { tabId: currentTabId },
        func: () => {
          if (window.__photoScan) {
            window.__photoScan.running = false;
          }
        }
      });

      stopButton.disabled = true;
      stopButton.textContent = "Stopping...";
    };

    while (true) {
      const state = await getPageState();

      if (!state) {
        throw new Error("Scanner state not found in Google Photos tab.");
      }

      // Upload the next batch.
      if (state.pending.length > 0) {
        const batch = state.pending;

        const response = await fetch(`${API}/api/photos/batch`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            scanId,
            photoUrls: batch
          })
        });

        if (!response.ok) {
          throw new Error("Backend upload failed: " + response.status);
        }

        const saved = await response.json();

        await acknowledgeBatch(batch.length);

        uploaded += saved.received;
        added += saved.added;
      }

      const statsResponse = await fetch(`${API}/api/photos/stats`);
      const stats = await statsResponse.json();

      finalStatus = state.status;

      result.textContent =
        "Status: " + state.status + "\n\n" +
        "Discovered URLs: " + state.count + "\n" +
        "Scroll steps: " + state.scrolls + "\n" +
        "Uploaded URLs: " + uploaded + "\n" +
        "New inventory records: " + added + "\n" +
        "Total saved URLs: " + stats.totalUniqueUrls + "\n\n" +
        "Read-only. Nothing deleted.";

      if (!state.running && state.pending.length === 0) {
        break;
      }

      await sleep(1000);
    }

    stopButton.remove();

    result.textContent +=
      "\n\nScan finished: " + finalStatus;

  } catch (error) {
    result.textContent =
      "Error: " + error.message +
      "\n\nPlease check that the local server is running.";
  } finally {
    scanning = false;
    scanButton.disabled = false;
  }
});


// ========================================
// MILESTONE 6: AUTOMATED FULL-LIBRARY CAPTURE
// ========================================

const captureButton = document.getElementById("capture");

captureButton.textContent = "Start Automated Thumbnail Capture";

captureButton.addEventListener("click", async () => {
  captureButton.disabled = true;

  try {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true
    });

    if (!tab?.id || !tab.url?.startsWith("https://photos.google.com/")) {
      throw new Error("Open Google Photos first.");
    }

    const mode = document.querySelector(
      'input[name="captureMode"]:checked'
    )?.value || "test";
    const testLimit = document.getElementById("testViewportLimit")?.value || "20";
    const controllerUrl = chrome.runtime.getURL(
      "capture.html" +
      "?tabId=" + encodeURIComponent(tab.id) +
      "&windowId=" + encodeURIComponent(tab.windowId) +
      "&mode=" + encodeURIComponent(mode) +
      "&limit=" + encodeURIComponent(testLimit)
    );

    if (mode === "full" && !confirm(
      "Start a full-library thumbnail recovery pass in the current Google Photos tab? This can take a long time."
    )) {
      return;
    }

    await chrome.windows.create({
      url: controllerUrl,
      type: "popup",
      width: 760,
      height: 600,
      focused: false
    });

    result.textContent =
      "Capture controller opened.\n\n" +
      "Keep Google Photos open in its original window.";

  } catch (error) {
    result.textContent = "Error: " + error.message;
  } finally {
    captureButton.disabled = false;
  }
});
