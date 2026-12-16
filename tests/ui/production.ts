import { test as base } from "@playwright/test";

// Exercise production-only permission checks in a separate Vite renderer.
const port = Number(process.env.JSHOW_UI_PORT ?? 5179) + 1;
export const productionTest = base.extend({ baseURL: `http://127.0.0.1:${port}` });
