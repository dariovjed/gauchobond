import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const offchain = fileURLToPath(new URL("../", import.meta.url));
const frontend = fileURLToPath(new URL("../../frontend/", import.meta.url));
const env = process.env;

function stopProcess(child) {
  if (child && child.exitCode === null && !child.signalCode) child.kill("SIGTERM");
}

async function start() {
  if (env.GAUCHOBOND_NETWORK !== "preprod" || env.GAUCHOBOND_LOCAL_DEMO === "1" || env.VITE_GAUCHOBOND_DEMO === "1") {
    throw new Error("Select GAUCHOBOND_NETWORK=preprod and leave demo signing disabled.");
  }
  if (!/^[0-9a-f]{56}$/.test(env.GAUCHOBOND_ASSET_POLICY ?? "") || !/^(?:[0-9a-f]{2}){0,32}$/.test(env.GAUCHOBOND_ASSET_NAME ?? "x")) {
    throw new Error("Configure the Preprod test asset policy and hex name first.");
  }
  const port = env.GAUCHOBOND_API_PORT ?? "3000";
  if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535) throw new Error("Invalid loopback API port.");
  const apiUrl = `http://127.0.0.1:${port}`;
  const api = spawn(process.execPath, ["dist/api/main.js"], { cwd: offchain, stdio: "inherit", env: { ...env, GAUCHOBOND_API_HOST: "127.0.0.1" } });
  let web;
  let abort = false;
  const shutdown = () => { abort = true; stopProcess(web); stopProcess(api); };
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, shutdown);
  try {
    let ready;
    for (let attempt = 0; attempt < 25 && !abort && api.exitCode === null; attempt++) {
      try {
        const response = await fetch(`${apiUrl}/ready`, { signal: AbortSignal.timeout(1_500) });
        if (response.ok) { ready = await response.json(); break; }
      } catch { /* The API may still be starting. */ }
      await delay(500);
    }
    if (abort) return;
    if (ready?.network !== "preprod" || ready.asset.policyId !== env.GAUCHOBOND_ASSET_POLICY || ready.asset.assetName !== env.GAUCHOBOND_ASSET_NAME) {
      throw new Error("The loopback API did not confirm the requested Preprod configuration.");
    }
    const browserEnv = Object.fromEntries(Object.entries(env).filter(([name]) => ["PATH", "HOME", "LANG", "TMPDIR", "TERM", "NODE_ENV"].includes(name)));
    web = spawn(process.execPath, ["node_modules/vite/bin/vite.js"], { cwd: frontend, stdio: "inherit", env: {
      ...browserEnv, GAUCHOBOND_WEB_API_TARGET: apiUrl, VITE_GAUCHOBOND_NETWORK: "preprod",
      VITE_GAUCHOBOND_ASSET_UNIT: ready.asset.policyId + ready.asset.assetName,
      VITE_GAUCHOBOND_ASSET_SYMBOL: env.GAUCHOBOND_ASSET_SYMBOL ?? "GB-TEST",
      VITE_GAUCHOBOND_ASSET_DECIMALS: env.GAUCHOBOND_ASSET_DECIMALS ?? "6",
    } });
    const status = await Promise.race([api, web].map((child) => new Promise((resolve, reject) => {
      child.once("exit", resolve); child.once("error", reject);
    })));
    if (!abort && status !== 0) process.exitCode = 1;
  } finally { shutdown(); }
}

try { await start(); }
catch (error) {
  console.error(error instanceof Error && ["Select", "Configure", "Invalid", "The loopback"].some((prefix) => error.message.startsWith(prefix)) ? error.message : "Preprod workspace could not start.");
  process.exitCode = 1;
}
