import { createRoot } from "react-dom/client";
import { App } from "./App";
import { createClient } from "./api";
import "./styles.css";

async function start() {
  const root = document.getElementById("root");
  if (!root) throw new Error("The GauchoBond root element is missing.");
  const demo = import.meta.env.DEV && import.meta.env.VITE_GAUCHOBOND_DEMO === "1"
    ? (await import("./demo")).createDemo()
    : undefined;
  createRoot(root).render(<App client={createClient()} demo={demo} />);
}

void start();
