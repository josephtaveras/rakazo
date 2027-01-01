import type { preflightLocalDockerHome } from "@rakazo/adapters";

type PreflightResult = Awaited<ReturnType<typeof preflightLocalDockerHome>>;

export function browserCachePreflightReport(result: PreflightResult) {
  const held =
    result.status === "busy" ||
    (result.status === "preflight_only" && result.attachment === "attached");
  return {
    exitCode: held ? 2 : 3,
    report: {
      ...result,
      detachment: "unsupported_provider" as const,
      cleanupAuthorized: false as const,
    },
  };
}
