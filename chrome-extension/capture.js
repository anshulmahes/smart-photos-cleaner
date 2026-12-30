
const API = "http://127.0.0.1:4317";

const params = new URLSearchParams(location.search);

const tabId = Number(params.get("tabId"));
const windowId = Number(params.get("windowId"));
const { mode, viewportLimit, retryDelay, testViewportLimit } = window.captureSettings;

const progress = document.getElementById("progress");
const stopButton = document.getElementById("stop");
document.getElementById("modeLabel").textContent = mode === "test"
  ? `Mode: controlled test (${testViewportLimit} viewport maximum).`
  : "Mode: full library (runs until targets are accepted or scrolling ends).";

let missingUrls = new Set();
let initialRecoveryTargetCount = 0;
let attemptedUrls = new Set();
let capturedUrls = new Set();

let stopped = false;
let completed = false;

let viewportCount = 0;
let savedCount = 0;
let matchedCount = 0;
let unmatchedCount = 0;
let failedCount = 0;
let repairedCount = 0;
let rejectedCount = 0;
let discoveredUrls = new Set();
let matchingTargetUrls = new Set();
let nonMatchingTargetUrls = new Set();
let discoveryElementCount = 0;
let insufficientDimensionsCount = 0;
let partialVisibilityCount = 0;
let ancestorClippingCount = 0;
let obstructionCount = 0;
let positionChangedCount = 0;
let eligibleCropCount = 0;
let uploadAttemptCount = 0;
let serverAcceptedUrls = new Set();
let serverRemainingCount = null;

const sleep = ms =>
  new Promise(resolve => setTimeout(resolve, ms));

// ========================================
// PROGRESS TRACKING
// ========================================

function showStatus(message) {
  progress.textContent = message;
}

function updateProgress(status) {
  showStatus(
    "Status: " + status + "\n\n" +

    "Recovery targets at start: " +
    initialRecoveryTargetCount + "\n" +

    "Viewports processed: " +
    viewportCount + "\n" +

    "Unique thumbnail URLs accepted: " +
    capturedUrls.size + "\n" +

    "Thumbnail elements discovered: " + discoveryElementCount + "\n" +
    "Unique thumbnail URLs discovered: " + discoveredUrls.size + "\n" +
    "URLs matching recovery targets: " + matchingTargetUrls.size + "\n" +
    "URLs not matching recovery targets: " + nonMatchingTargetUrls.size + "\n" +
    "Excluded: insufficient dimensions: " + insufficientDimensionsCount + "\n" +
    "Excluded: partial viewport visibility: " + partialVisibilityCount + "\n" +
    "Excluded: ancestor clipping: " + ancestorClippingCount + "\n" +
    "Excluded: overlays/obstruction: " + obstructionCount + "\n" +
    "Excluded: position changed: " + positionChangedCount + "\n" +
    "Eligible crops generated: " + eligibleCropCount + "\n" +
    "Upload attempts: " + uploadAttemptCount + "\n" +
    "Server-confirmed accepted thumbnails: " + serverAcceptedUrls.size + "\n" +

    "Thumbnails saved locally: " +
    savedCount + "\n" +

    "Existing invalid thumbnails repaired: " +
    repairedCount + "\n" +

    "Matched inventory records: " +
    matchedCount + "\n" +

    "Not matched: " +
    unmatchedCount + "\n" +

    "Rejected crops: " + rejectedCount + "\n" +
    "Failed uploads: " + failedCount + "\n" +

    "Server-confirmed remaining recovery targets: " +
    (serverRemainingCount === null ? Math.max(0, missingUrls.size - serverAcceptedUrls.size) : serverRemainingCount) + "\n\n" +

    "No Google Photos items have been deleted."
  );
}

// ========================================
// EXECUTE SCRIPT IN GOOGLE PHOTOS
// ========================================

async function runInPhotos(func, args = []) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    args,
    func
  });

  return results[0]?.result;
}

// ========================================
// LOAD RECOVERY TARGETS
// ========================================

async function loadMissingThumbnails() {
  const response = await fetch(
    `${API}/api/thumbnails/recovery`,
    {
      cache: "no-store"
    }
  );

  if (!response.ok) {
    throw new Error(
      "Could not load recovery targets"
    );
  }

  const result = await response.json();

  missingUrls = new Set(result.urls);
  initialRecoveryTargetCount = missingUrls.size;

  return missingUrls.size;
}

async function reconcileRemainingTargets() {
  const response = await fetch(`${API}/api/thumbnails/recovery`, { cache: "no-store" });
  if (!response.ok) throw new Error("Could not reconcile remaining recovery targets with the server.");
  const result = await response.json();
  serverRemainingCount = window.captureDiagnostics.serverRemainingCount(result);
  if (serverRemainingCount === null) throw new Error("Server returned an invalid recovery target count.");
  missingUrls = new Set(result.urls || []);
  return serverRemainingCount;
}

// ========================================
// INITIALIZE GOOGLE PHOTOS PAGE
// ========================================

async function initializePage() {
  return runInPhotos(() => {

    function findScrollContainer() {
      let best = document.scrollingElement;
      let bestScore = 0;

      for (const el of document.querySelectorAll("*")) {
        const style = getComputedStyle(el);

        if (
          !["auto", "scroll"].includes(
            style.overflowY
          )
        ) {
          continue;
        }

        if (
          el.scrollHeight <=
          el.clientHeight + 100
        ) {
          continue;
        }

        const rect = el.getBoundingClientRect();

        const score =
          rect.width * rect.height;

        if (score > bestScore) {
          best = el;
          bestScore = score;
        }
      }

      return best;
    }

    const container = findScrollContainer();

    window.__photoCapture = {
      container
    };

    container.scrollTop = 0;

    return {
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight
    };
  });
}

// ========================================
// COLLECT FULLY VISIBLE THUMBNAILS
// ========================================

async function collectVisibleThumbnails() {
  return runInPhotos(targetUrls => {
    const found = new Map();
    const targets = new Set(targetUrls);
    const discovered = new Set();
    const diagnostics = { totalElements: 0, matchingTargetUrls: [], nonMatchingTargetUrls: [], insufficientDimensions: 0, partialViewport: 0, ancestorClipping: 0, obstruction: 0 };

    for (const el of document.querySelectorAll("*")) {
      const bg =
        getComputedStyle(el).backgroundImage;

      if (
        !bg.includes(
          "photos.fife.usercontent.google.com"
        )
      ) {
        continue;
      }

      const match = bg.match(
        /url\(["']?(.*?)["']?\)/
      );

      if (!match) continue;

      let url;

      try {
        url = new URL(
          match[1],
          location.href
        );

      } catch {
        continue;
      }

      if (
        url.hostname !==
        "photos.fife.usercontent.google.com"
      ) {
        continue;
      }

      diagnostics.totalElements++;
      discovered.add(url.href);
      if (targets.has(url.href)) diagnostics.matchingTargetUrls.push(url.href);
      else diagnostics.nonMatchingTargetUrls.push(url.href);

      const rect =
        el.getBoundingClientRect();

      // Keep the established size threshold and classify each exclusion.
      if (rect.width < 64 || rect.height < 64) {
        diagnostics.insufficientDimensions++;
        continue;
      }

      if (
        rect.bottom > window.innerHeight - 2 ||
        rect.top < 2 ||
        rect.right > window.innerWidth - 2 ||
        rect.left < 2
      ) {
        diagnostics.partialViewport++;
        continue;
      }

      // Reject elements clipped by parent containers.
      let clipped = false;

      for (
        let parent = el.parentElement;
        parent;
        parent = parent.parentElement
      ) {
        const style = getComputedStyle(parent);

        const parentRect =
          parent.getBoundingClientRect();

        const clipsVertically =
          /auto|scroll|hidden|clip/.test(
            style.overflowY
          );

        const clipsHorizontally =
          /auto|scroll|hidden|clip/.test(
            style.overflowX
          );

        if (
          clipsVertically &&
          (
            rect.top < parentRect.top ||
            rect.bottom > parentRect.bottom
          )
        ) {
          clipped = true;
          break;
        }

        if (
          clipsHorizontally &&
          (
            rect.left < parentRect.left ||
            rect.right > parentRect.right
          )
        ) {
          clipped = true;
          break;
        }
      }

      if (clipped) { diagnostics.ancestorClipping++; continue; }

      // Check for sticky headers and obvious overlays.
      const samplePoints = [
        [0.1, 0.1],
        [0.9, 0.1],
        [0.5, 0.5],
        [0.1, 0.9],
        [0.9, 0.9]
      ];

      const visible = samplePoints.every(
        ([x, y]) => {
          const hit = document.elementFromPoint(
            rect.left + rect.width * x,
            rect.top + rect.height * y
          );

          return hit && (
            el.contains(hit) ||
            hit.contains(el)
          );
        }
      );

      if (!visible) { diagnostics.obstruction++; continue; }

      const previous = found.get(url.href);

      const area =
        rect.width * rect.height;

      const previousArea = previous
        ? previous.width * previous.height
        : 0;

      // Retain the largest rectangle for each URL.
      if (area > previousArea) {
        found.set(url.href, {
          url: url.href,
          x: rect.left,
          y: rect.top,
          width: rect.width,
          height: rect.height
        });
      }
    }

    return {
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      items: [...found.values()],
      diagnostics: {
        ...diagnostics,
        uniqueUrls: [...discovered],
        matchingTargetUrls: [...new Set(diagnostics.matchingTargetUrls)],
        nonMatchingTargetUrls: [...new Set(diagnostics.nonMatchingTargetUrls)]
      }
    };
  }, [[...missingUrls]]);
}

// ========================================
// CAPTURE AND VALIDATE VIEWPORT
// ========================================

async function captureViewport(page) {
  const d = page.diagnostics || {};
  discoveryElementCount += d.totalElements || 0;
  for (const url of d.uniqueUrls || []) discoveredUrls.add(url);
  for (const url of d.matchingTargetUrls || []) matchingTargetUrls.add(url);
  for (const url of d.nonMatchingTargetUrls || []) nonMatchingTargetUrls.add(url);
  insufficientDimensionsCount += d.insufficientDimensions || 0;
  partialVisibilityCount += d.partialViewport || 0;
  ancestorClippingCount += d.ancestorClipping || 0;
  obstructionCount += d.obstruction || 0;

  const freshItems = page.items.filter(
    item =>
      missingUrls.has(item.url) &&
      !attemptedUrls.has(item.url)
  );

  if (!freshItems.length) {
    return;
  }

  // Confirm that the original Google Photos tab
  // is still active before taking a screenshot.
  const [activeTab] = await chrome.tabs.query({
    active: true,
    windowId
  });

  if (
    activeTab?.id !== tabId ||
    !activeTab.url?.startsWith(
      "https://photos.google.com/"
    )
  ) {
    throw new Error(
      "Google Photos tab changed"
    );
  }

  const screenshot =
    await chrome.tabs.captureVisibleTab(
      windowId,
      {
        format: "jpeg",
        quality: 90
      }
    );

  // Confirm that the tab did not change.
  const [afterCapture] = await chrome.tabs.query({
    active: true,
    windowId
  });

  if (afterCapture?.id !== tabId) {
    throw new Error(
      "Active tab changed during capture"
    );
  }

  // Recheck thumbnail positions to detect
  // unexpected scrolling or layout changes.
  const current =
    await collectVisibleThumbnails();

  if (
    current.viewportWidth !== page.viewportWidth ||
    current.viewportHeight !== page.viewportHeight
  ) {
    return;
  }

  const positions = new Map(
    current.items.map(item => [
      item.url,
      item
    ])
  );

  const screenshotImage = new Image();

  await new Promise((resolve, reject) => {
    screenshotImage.onload = resolve;
    screenshotImage.onerror = reject;
    screenshotImage.src = screenshot;
  });

  const scaleX =
    screenshotImage.naturalWidth /
    page.viewportWidth;

  const scaleY =
    screenshotImage.naturalHeight /
    page.viewportHeight;

  const crops = [];

  for (const item of freshItems) {
    const now = positions.get(item.url);

    if (!now) { positionChangedCount++; continue; }

    const positionChanged = [
      "x",
      "y",
      "width",
      "height"
    ].some(
      key =>
        Math.abs(now[key] - item[key]) > 1
    );

    if (positionChanged) { positionChangedCount++; continue; }

    const sx = Math.round(
      item.x * scaleX
    );

    const sy = Math.round(
      item.y * scaleY
    );

    const sw = Math.round(
      (item.x + item.width) * scaleX
    ) - sx;

    const sh = Math.round(
      (item.y + item.height) * scaleY
    ) - sy;

    // Reject partial crops.
    if (
      sx < 0 ||
      sy < 0 ||
      sx + sw > screenshotImage.naturalWidth ||
      sy + sh > screenshotImage.naturalHeight ||
      sw < 64 ||
      sh < 64
    ) {
      insufficientDimensionsCount++;
      continue;
    }

    const aspectRatio =
      Math.max(sw, sh) /
      Math.min(sw, sh);

    if (aspectRatio > 5) {
      insufficientDimensionsCount++;
      continue;
    }

    const canvas =
      document.createElement("canvas");

    // Preserve the aspect ratio and limit
    // the maximum output dimension to 500px.
    const scale = Math.min(
      1,
      500 / Math.max(sw, sh)
    );

    canvas.width = Math.round(
      sw * scale
    );

    canvas.height = Math.round(
      sh * scale
    );

    if (
      canvas.width < 64 ||
      canvas.height < 64
    ) {
      insufficientDimensionsCount++;
      continue;
    }

    const context = canvas.getContext("2d");

    context.drawImage(
      screenshotImage,
      sx,
      sy,
      sw,
      sh,
      0,
      0,
      canvas.width,
      canvas.height
    );

    crops.push({
      url: item.url,
      dataUrl: canvas.toDataURL(
        "image/jpeg",
        0.82
      )
    });
    eligibleCropCount++;
  }

  // ======================================
  // UPLOAD VALIDATED CROPS
  // ======================================

  for (let i = 0; i < crops.length; i += 10) {
    if (stopped) break;

    const batch = crops.slice(
      i,
      i + 10
    );

    let lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
      uploadAttemptCount++;
      const response = await fetch(
        `${API}/api/thumbnails/batch`,
        {
          method: "POST",

          headers: {
            "Content-Type": "application/json"
          },

          body: JSON.stringify({
            items: batch
          })
        }
      );

      if (!response.ok) {
        throw new Error(
          "HTTP " + response.status
        );
      }

      const result = await response.json();

      savedCount += result.saved || 0;
      repairedCount += result.repaired || 0;
      matchedCount += result.matched || 0;
      unmatchedCount += result.unmatched || 0;
      rejectedCount += result.rejected || 0;

      // Only mark server-accepted URLs as complete.
      // Rejected thumbnails remain eligible for retry.
      for (const url of result.acceptedUrls || []) {
        attemptedUrls.add(url);
        capturedUrls.add(url);
        serverAcceptedUrls.add(url);
      }
      lastError = null;
      break;
      } catch (error) {
        lastError = error;
        if (attempt < 2) await sleep(retryDelay(attempt));
      }
    }
    if (lastError) {
      failedCount += batch.length;
      console.error("Thumbnail batch failed after retries:", lastError);
    }

    updateProgress("Capturing");
  }
}

// ========================================
// SCROLL WITH INCREASED OVERLAP
// ========================================

async function scrollNext() {
  return runInPhotos(() => {
    const state = window.__photoCapture;

    if (!state?.container) {
      return {
        moved: false,
        error: "Scroll container missing"
      };
    }

    const container = state.container;

    const before = container.scrollTop;

    // Scroll only 45% of the viewport.
    // This provides 55% overlap between captures.
    container.scrollBy({
      top: Math.max(
        1,
        Math.floor(
          container.clientHeight * 0.45
        )
      ),
      behavior: "instant"
    });

    return {
      before,
      after: container.scrollTop,
      moved: container.scrollTop > before + 1
    };
  });
}

// ========================================
// START SMART THUMBNAIL RECOVERY
// ========================================

async function startCapture() {
  if (
    !params.has("tabId") ||
    !params.has("windowId") ||
    !Number.isInteger(tabId) ||
    !Number.isInteger(windowId)
  ) {
    throw new Error(
      "Missing Google Photos tab information."
    );
  }

  const healthResponse = await fetch(
    `${API}/api/health`
  );

  if (!healthResponse.ok) {
    throw new Error(
      "Local server is not responding."
    );
  }

  const [tab] = await chrome.tabs.query({
    active: true,
    windowId
  });

  if (
    !tab ||
    tab.id !== tabId ||
    !tab.url?.startsWith(
      "https://photos.google.com/"
    )
  ) {
    throw new Error(
      "Google Photos is no longer the active tab in its original window."
    );
  }

  const missingCount =
    await loadMissingThumbnails();

  if (missingCount === 0) {
    updateProgress(
      "No recovery targets found"
    );

    return;
  }

  showStatus(
    "Recovery targets: " +
    missingCount +
    "\nStarting smart thumbnail recovery..."
  );

  await initializePage();

  // Allow Google Photos to render.
  await sleep(1800);

  let noMovementCount = 0;

  updateProgress("Starting");

  while (
    !stopped &&
    noMovementCount < 6 &&
    attemptedUrls.size < missingUrls.size &&
    viewportCount < viewportLimit
  ) {
    const page =
      await collectVisibleThumbnails();

    if (page) {
      await captureViewport(page);
    }

    if (stopped) break;

    viewportCount++;

    updateProgress("Capturing");

    if (attemptedUrls.size >= missingUrls.size) {
      break;
    }

    const movement = await scrollNext();

    if (!movement || movement.error) {
      throw new Error(
        movement?.error ||
        "Could not scroll Google Photos."
      );
    }

    if (movement.moved) {
      noMovementCount = 0;
    } else {
      noMovementCount++;
    }

    // Wait for the next viewport to render.
    await sleep(1800);
  }

  completed =
    !stopped &&
    attemptedUrls.size >= missingUrls.size;

  let finalStatus;

  if (stopped) {
    finalStatus = "Stopped by user";

  } else if (completed) {
    finalStatus = "All recovery targets accepted";

  } else if (viewportCount >= viewportLimit) {
    finalStatus = "Test viewport limit reached";

  } else {
    finalStatus =
      "Recovery pass finished; some targets may remain";
  }

  try {
    await reconcileRemainingTargets();
  } catch (error) {
    serverRemainingCount = null;
    finalStatus += " (server remaining count unavailable)";
    console.warn("Recovery target reconciliation failed:", error.message);
  }

  updateProgress(finalStatus);

  progress.textContent +=
    "\n\nRecovery summary:" +
    "\nTargets at start: " + initialRecoveryTargetCount +
    "\nAccepted: " + serverAcceptedUrls.size +
    "\nRemaining: " +
    (serverRemainingCount === null ? "unavailable" : serverRemainingCount);
}

// ========================================
// STOP BUTTON
// ========================================

stopButton.addEventListener("click", () => {
  stopped = true;

  stopButton.disabled = true;
  stopButton.textContent = "Stopping...";

  updateProgress("Stopping");
});

// ========================================
// INITIALIZE CAPTURE CONTROLLER
// ========================================

startCapture()
  .catch(error => {
    console.error(error);

    updateProgress(
      "Error: " + error.message
    );
  })
  .finally(async () => {
    if (serverRemainingCount === null) {
      try {
        await reconcileRemainingTargets();
      } catch (error) {
        console.warn("Final recovery reconciliation unavailable:", error.message);
      }
      updateProgress(stopped ? "Stopped by user" : "Finished");
    }
    stopButton.disabled = true;
    stopButton.textContent = "Capture finished";
  });
