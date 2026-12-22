/**
 * Presentation boundary for an account-opening landing-page request.
 *
 * The host supplies request({ signal }) and normalises successful responses to
 * { outcome: 'verified' | 'rejected' | 'timeout' | 'unavailable' }.
 * Only an explicit rejected outcome invokes the host's existing rejection view.
 * Import landing-page.css alongside this module in the host application.
 * This component does not save progress, retry automatically, or grant access.
 */

// Provisional copy: source spec Open Q8 still requires wording and sign-off.
export const TEMPORARY_ERROR_COPY = Object.freeze({
  title: 'Your application is paused',
  description: 'Something went wrong temporarily. Please try again.',
  action: 'Try again',
});

export function mountLandingPage({
  container,
  request,
  renderVerified,
  renderRejected,
  timeoutMs,
}) {
  if (!container || typeof container.replaceChildren !== 'function') {
    throw new TypeError('A landing-page container is required');
  }
  for (const callback of [request, renderVerified, renderRejected]) {
    if (typeof callback !== 'function') {
      throw new TypeError('Request, verified and rejection renderers are required');
    }
  }
  // The host chooses the request deadline; this component defines no retry policy.
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
    throw new RangeError('timeoutMs must be a positive 32-bit integer');
  }

  const document = container.ownerDocument;
  let generation = 0;
  let cancelActive;
  let disposed = false;

  function showTemporaryError() {
    const panel = document.createElement('section');
    panel.className = 'landing-page-message landing-page-message--temporary';
    panel.setAttribute('role', 'status');
    panel.setAttribute('aria-live', 'polite');
    panel.setAttribute('aria-atomic', 'true');

    const icon = document.createElement('span');
    icon.className = 'landing-page-message__pause';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = 'Ⅱ';
    const title = document.createElement('h2');
    title.textContent = TEMPORARY_ERROR_COPY.title;
    const description = document.createElement('p');
    description.textContent = TEMPORARY_ERROR_COPY.description;
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = TEMPORARY_ERROR_COPY.action;
    retry.addEventListener('click', () => {
      if (retry.disabled) return;
      retry.disabled = true;
      void run();
    });
    panel.append(icon, title, description, retry);
    container.replaceChildren(panel);
    // Focus makes the async outcome discoverable without relying on colour.
    title.tabIndex = -1;
    title.focus();
  }

  async function run() {
    if (disposed) return;
    const current = ++generation;
    cancelActive?.();
    const controller = new AbortController();
    let timer;
    let cancel;
    const interrupted = new Promise((resolve) => {
      cancel = resolve;
      timer = setTimeout(() => {
        // Settle our own deadline even when the host ignores AbortSignal.
        resolve({ outcome: 'timeout' });
        controller.abort();
      }, timeoutMs);
    });
    cancelActive = () => {
      clearTimeout(timer);
      cancel({ outcome: 'unavailable' });
      controller.abort();
    };

    const loading = document.createElement('p');
    loading.setAttribute('role', 'status');
    loading.textContent = 'Loading your application…';
    container.replaceChildren(loading);
    container.setAttribute('aria-busy', 'true');

    let result;
    try {
      result = await Promise.race([
        Promise.resolve().then(() => controller.signal.aborted
          ? { outcome: 'unavailable' }
          : request({ signal: controller.signal })),
        interrupted,
      ]);
    } catch {
      // Transport failures are not eligibility decisions. Never show raw errors.
      result = { outcome: 'unavailable' };
    } finally {
      clearTimeout(timer);
    }
    if (disposed || generation !== current) return;
    cancelActive = undefined;
    container.removeAttribute('aria-busy');

    if (result?.outcome === 'verified') {
      renderVerified(container, result);
    } else if (result?.outcome === 'rejected') {
      // Preserve the host application's genuine rejection presentation verbatim.
      renderRejected(container, result);
    } else {
      // Includes timeout, unavailable and unrecognised/missing responses.
      showTemporaryError();
    }
  }

  return {
    ready: run(),
    retry: run,
    dispose() {
      disposed = true;
      ++generation;
      cancelActive?.();
      cancelActive = undefined;
      container.removeAttribute('aria-busy');
    },
  };
}
