import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Keep native / heavy Node-only packages out of the bundler so they load
  // as normal CommonJS requires at runtime.
  outputFileTracingIncludes: {
    "/api/*": ["./lib/retrievalWorker.mjs", "./lib/vectorMath.mjs", "./lib/vectorStore.mjs"],
    ...(process.env.TACIT_DB_MODE === "hosted" ? {
      "/api/**": ["./models/**", "./data/seed.json", "./node_modules/onnxruntime-node/bin/napi-v3/linux/x64/**"],
    } : {}),
  },
  // A hosted function has a size limit. Leave out what it can never use.
  ...(process.env.TACIT_DB_MODE === "hosted" ? { outputFileTracingExcludes: {
    "/**": ["./node_modules/onnxruntime-node/bin/napi-v3/{darwin,win32}/**", "./node_modules/onnxruntime-node/bin/napi-v3/linux/arm64/**",
      "./node_modules/onnxruntime-web/dist/*.wasm", "./node_modules/onnxruntime-web/dist/*.map", "./data/crm360/**", "./deck/**", "./docs/**"],
  } } : {}),
  serverExternalPackages: ["pg", "better-sqlite3", "@xenova/transformers"],
};

export default nextConfig;
