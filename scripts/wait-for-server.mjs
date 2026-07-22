const HOST = "127.0.0.1";
const PORT = 3002;
const TIMEOUT_MS = 60_000;
const INTERVAL_MS = 300;

async function isServerReady() {
  try {
    const res = await fetch(`http://${HOST}:${PORT}/api/health`);
    return res.ok;
  } catch {
    return false;
  }
}

const startedAt = Date.now();
console.log(
  `[wait-for-server] waiting for http://${HOST}:${PORT}/api/health ...`,
);

while (Date.now() - startedAt < TIMEOUT_MS) {
  if (await isServerReady()) {
    console.log("[wait-for-server] server ready");
    process.exit(0);
  }
  await new Promise((resolve) => setTimeout(resolve, INTERVAL_MS));
}

console.error(`[wait-for-server] timeout after ${TIMEOUT_MS}ms`);
process.exit(1);
