import { execSync } from "node:child_process";

const PORTS = [3001, 3002];

function killPort(port) {
  try {
    const out = execSync(`netstat -ano | findstr :${port}`, {
      encoding: "utf8",
      stdio: ["pipe", "pipe", "ignore"],
    });
    const pids = new Set();
    for (const line of out.split(/\r?\n/)) {
      if (!line.includes("LISTENING")) continue;
      const pid = line.trim().split(/\s+/).at(-1);
      if (pid && /^\d+$/.test(pid)) pids.add(pid);
    }
    for (const pid of pids) {
      try {
        execSync(`taskkill /PID ${pid} /F`, { stdio: "ignore" });
        console.log(`[kill-ports] stopped PID ${pid} on :${port}`);
      } catch {
        // already exited
      }
    }
  } catch {
    // port not in use
  }
}

for (const port of PORTS) {
  killPort(port);
}
