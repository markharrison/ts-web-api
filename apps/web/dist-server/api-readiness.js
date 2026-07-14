const DEFAULT_API_URL = "http://localhost:5174";
const DEFAULT_RETRY_MS = 1_000;
const MAX_RETRY_MS = 10_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 3_000;
function positiveNumber(value, fallback) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}
function delay(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
function readinessUrl() {
    const baseUrl = (process.env.API_URL ?? DEFAULT_API_URL).replace(/\/$/, "");
    return `${baseUrl}/ready`;
}
export async function waitForApi() {
    const url = readinessUrl();
    const initialRetryMs = positiveNumber(process.env.API_READY_RETRY_MS ?? process.env.API_HEALTH_RETRY_MS, DEFAULT_RETRY_MS);
    const requestTimeoutMs = positiveNumber(process.env.API_READY_TIMEOUT_MS ?? process.env.API_HEALTH_TIMEOUT_MS, DEFAULT_REQUEST_TIMEOUT_MS);
    let attempt = 0;
    let retryMs = initialRetryMs;
    console.log(`Waiting for Thor API at ${url}...`);
    while (true) {
        attempt += 1;
        try {
            const response = await fetch(url, {
                headers: { accept: "application/json" },
                signal: AbortSignal.timeout(requestTimeoutMs),
            });
            if (response.ok) {
                console.log(`Thor API is ready at ${url}`);
                return;
            }
            if (attempt === 1 || attempt % 5 === 0) {
                console.warn(`Thor API readiness check returned ${response.status}; retrying in ${retryMs}ms`);
            }
        }
        catch (error) {
            if (attempt === 1 || attempt % 5 === 0) {
                const reason = error instanceof Error ? error.message : String(error);
                console.warn(`Thor API is not ready (${reason}); retrying in ${retryMs}ms`);
            }
        }
        await delay(retryMs);
        retryMs = Math.min(Math.round(retryMs * 1.5), MAX_RETRY_MS);
    }
}
