(function exposeCaptureSettings() {
  const params = new URLSearchParams(window.location.search);
  const mode = params.get('mode') === 'full' ? 'full' : 'test';
  const allowedLimits = [20, 50, 100, 200];
  const requestedLimit = Number.parseInt(params.get('limit'), 10);
  const testViewportLimit = allowedLimits.includes(requestedLimit) ? requestedLimit : 20;
  window.captureSettings = Object.freeze({
    mode,
    allowedTestViewportLimits: allowedLimits,
    testViewportLimit,
    viewportLimit: mode === 'test' ? testViewportLimit : Number.POSITIVE_INFINITY,
    retryDelay: attempt => Math.min(4000, 500 * (2 ** Math.max(0, attempt)))
  });
  window.captureDiagnostics = Object.freeze({
    serverRemainingCount: result => {
      const count = Number(result?.total);
      return Number.isInteger(count) && count >= 0 ? count : null;
    }
  });
})();
