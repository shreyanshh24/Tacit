import {defineConfig} from "@playwright/test";
if (!process.env.TEST_URL || !process.env.TEST_SESSION) throw Error("Use npm run test:browser");
export default defineConfig({
  testIgnore: process.env.EVAL_CHAT === "1" ? [] : ["**/liveChat.spec.ts"],
  workers: 1, retries: 0, reporter:"list", outputDir:"../test-results",
  expect:{timeout:4000},
  use:{baseURL:process.env.TEST_URL, channel:process.platform==="win32" ? "chrome" : undefined},
});
