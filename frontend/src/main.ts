// The app shell: top bar (tabs, boat state, E-STOP), the pages, the status bar.
// One Store holds what the backend forwards; one Connection talks to the backend.

import "@fontsource/chakra-petch/500.css";
import "@fontsource/chakra-petch/600.css";
import "@fontsource/chakra-petch/700.css";
import "@fontsource/share-tech-mono/400.css";
import "leaflet/dist/leaflet.css";
import "./styles.css";

import { Connection } from "./api/connection";
import { MissionPage } from "./pages/mission";
import type { Page } from "./pages/page";
import { placeholderPage } from "./pages/placeholder";
import { SensorPage } from "./pages/sensor";
import { TelemetryPage } from "./pages/telemetry";
import { Store } from "./state/store";
import { h } from "./ui/dom";
import { StatusBar } from "./ui/statusbar";
import { PAGES, TopBar } from "./ui/topbar";

const TICK_MS = 500;

const store = new Store();
const connection = new Connection(store);

const pages: Record<string, Page> = {
  mission: new MissionPage(store, connection),
  telemetry: new TelemetryPage(store, connection),
  sensor: new SensorPage(store, connection),
  runs: placeholderPage("Runs", "M7"),
};

const topBar = new TopBar(store, connection);
const statusBar = new StatusBar(store);
const pageArea = h("main", { class: "page" });
for (const page of Object.values(pages)) {
  page.el.hidden = true;
  pageArea.append(page.el);
}
document.getElementById("app")!.append(topBar.el, pageArea, statusBar.el);

// Pages by URL hash (#mission, #telemetry, …), so the browser's back button works.
let current: Page | null = null;
function route(): void {
  const id = location.hash.slice(1);
  const known = PAGES.some((p) => p.id === id);
  if (!known) {
    location.replace("#mission");
    return;
  }
  const next = pages[id];
  if (next === current) return;
  if (current) {
    current.hide();
    current.el.hidden = true;
  }
  next.el.hidden = false;
  next.show();
  current = next;
  topBar.setPage(id);
}
window.addEventListener("hashchange", route);
route();

// Ages, stale marking and the clock change without any message arriving.
setInterval(() => {
  const now = Date.now();
  topBar.render(now);
  statusBar.render(now);
  current?.tick(now);
}, TICK_MS);

connection.start();
