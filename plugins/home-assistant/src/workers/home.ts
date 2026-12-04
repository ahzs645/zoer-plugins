// Handler for home.inspect, home.switch and home.update.install (worker/home.js).
import { runWorker } from "@zoer/plugin-sdk";
import { homeAction } from "../home";

await runWorker(homeAction);
