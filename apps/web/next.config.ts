import type { NextConfig } from "next";
import { PHASE_PRODUCTION_BUILD } from "next/constants";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  transpilePackages: [
    "@myai/api-client",
    "@myai/design-tokens",
    "@myai/shared-schemas",
    "@myai/shared-types",
  ],
};

/**
 * The callables enforce App Check by default outside the emulator (apps/functions/src/core/firebase.ts). A browser
 * built without the site key would be rejected before any handler runs, so stop that release at build time.
 */
function checkAppCheckPairing() {
  if (process.env.NEXT_PUBLIC_USE_EMULATORS === "true") return;
  const mode = process.env.MYAI_WEB_APP_CHECK ?? "enforce";
  if (!["monitor", "enforce"].includes(mode)) throw new Error("MYAI_WEB_APP_CHECK must be monitor or enforce");
  if (mode === "enforce" && !process.env.NEXT_PUBLIC_APP_CHECK_SITE_KEY?.trim())
    throw new Error("NEXT_PUBLIC_APP_CHECK_SITE_KEY is required. Set MYAI_WEB_APP_CHECK=monitor only while the functions run APP_CHECK_MODE=monitor.");
}

export default function config(phase: string): NextConfig {
  if (phase === PHASE_PRODUCTION_BUILD) checkAppCheckPairing();
  return nextConfig;
}
