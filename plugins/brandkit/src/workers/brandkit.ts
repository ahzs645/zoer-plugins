// Handler for brands.preview, brands.fetch-github and brands.import (worker/brandkit.js).
import { runWorker } from "@zoer/plugin-sdk";
import { brandkitAction } from "../actions";

await runWorker(brandkitAction);
