import { isAnubisChallenge, solveAnubis } from 'Util/Anubis';
import { isCloudflareChallenge, solveCloudflare, withClearanceUserAgent } from 'Util/Cloudflare';
import { buildCookies, setCookies } from 'Util/Cookies';

// Rebuild a Response from an already-read body so callers can still read it.
function rebuildResponse(res: Response, bodyText: string): Response {
  const nullBody =
    res.status === 204 || res.status === 304 || (res.status >= 100 && res.status < 200);

  return new Response(nullBody ? null : bodyText, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
}

// A wrapper around fetch since RN messes up handling of cookies
// A burst of same-host requests is what got the provider to answer 503 and then block
// the IP outright -- space them out just enough to stop looking like a crawler.
const lastFetchAt = new Map<string, number>();
const MIN_FETCH_GAP_MS = 300;
const FETCH_TIMEOUT_MS = 15_000;

export async function customFetch(
  input: RequestInfo | URL,
  init?: RequestInit | undefined,
  retried = false
): Promise<Response> {
  const t0 = Date.now();
  const url = input instanceof Request ? input.url : input.toString();
  const { hostname } = new URL(url);

  const sentCookies = buildCookies(hostname);
  const lastAt = lastFetchAt.get(hostname) ?? 0;
  const gapWait = lastAt + MIN_FETCH_GAP_MS - Date.now();
  if (gapWait > 0) {
    await new Promise((resolve) => setTimeout(resolve, gapWait));
  }
  lastFetchAt.set(hostname, Date.now());

  // RN's fetch has no default timeout -- a stalled connection blocks the caller
  // forever (the provider rotation loop hung on exactly this). Abort and let the
  // caller rotate to the next mirror.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  let res: Response;
  try {
    res = await fetch(input, {
      ...init,
      signal: controller.signal,
      headers: {
        ...(init?.headers || {}),
        Cookie: sentCookies,
      },
      credentials: 'omit', // Omit cookies and handle ourselves
      keepalive: true,
    });
  } catch (error) {
    clearTimeout(timer);
    console.log(`LumenPerf TIMEOUT host=${hostname} path=${new URL(url).pathname} after=${Date.now() - t0}ms err=${String(error).slice(0, 80)}`);
    throw error;
  }
  clearTimeout(timer);

  const tFetch = Date.now();

  setCookies(hostname, res);

  const bodyText = await res.text();

  // A bot check stands in for the content that was asked for -- Anubis serves its
  // proof-of-work interstitial as an HTTP 200, Cloudflare mostly a 403. Either way the
  // fix is the same: pass it once, which leaves a cookie in the jar, then transparently
  // re-drive the request. `retried` bounds it to a single attempt, so a clearance that
  // is refused fails the request instead of looping.
  if (!retried) {
    if (isAnubisChallenge(bodyText)) {
      const tSolve = Date.now();
      const solved = await solveAnubis(url, bodyText, init?.headers, sentCookies);
      console.log(`LumenPerf ANUBIS host=${hostname} solve=${Date.now() - tSolve}ms solved=${solved}`);

      if (solved) {
        const retry = await customFetch(input, init, true);
        console.log(`LumenPerf RETRY host=${hostname} total=${Date.now() - t0}ms`);
        return retry;
      }
    }

    if (isCloudflareChallenge(bodyText, res.status, res.headers)) {
      const tSolve = Date.now();
      const solved = await solveCloudflare(url, init?.headers);
      console.log(`LumenPerf CLOUDFLARE host=${hostname} solve=${Date.now() - tSolve}ms solved=${solved}`);

      if (solved) {
        // Not the headers we came in with: Cloudflare pins the clearance to the user
        // agent that earned it, and these were built before there was a challenge to
        // earn one for. Sending the stale one back with the new cookie is refused, and
        // the one retry there is would be spent on it.
        const retry = await customFetch(
          input,
          { ...init, headers: withClearanceUserAgent(init?.headers, hostname) },
          true
        );
        console.log(`LumenPerf RETRY host=${hostname} total=${Date.now() - t0}ms`);
        return retry;
      }
    }
  }

  console.log(`LumenPerf FETCH host=${hostname} path=${new URL(url).pathname} status=${res.status} fetch=${tFetch - t0}ms total=${Date.now() - t0}ms retried=${retried}`);

  return rebuildResponse(res, bodyText);
}
