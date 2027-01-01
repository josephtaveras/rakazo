import { timingSafeEqual } from "node:crypto";
import type { RequestListener } from "node:http";
import {
  DESKTOP_STACK_CHALLENGE_HEADER,
  isStackChallenge,
} from "@rakazo/core/node/desktop-stack-identity";
import { ENHANCED_CLIENT_HEADER, isEnhancedSecret } from "@rakazo/core/node/enhanced-local";

export function requireEnhancedClient(secret: string, handle: RequestListener): RequestListener {
  if (!isEnhancedSecret(secret)) throw new Error("Enhanced client authentication is unavailable.");
  return (request, response) => {
    const provided = request.headers[ENHANCED_CLIENT_HEADER];
    const proof =
      request.method === "GET" &&
      request.url === "/.well-known/rakazo-desktop-stack" &&
      isStackChallenge(request.headers[DESKTOP_STACK_CHALLENGE_HEADER]);
    const authorized =
      isEnhancedSecret(provided) && timingSafeEqual(Buffer.from(secret), Buffer.from(provided));
    if (!proof && !authorized) {
      response.writeHead(403, { "cache-control": "no-store" }).end();
      return;
    }
    delete request.headers[ENHANCED_CLIENT_HEADER];
    for (let index = request.rawHeaders.length - 2; index >= 0; index -= 2) {
      if (request.rawHeaders[index]?.toLowerCase() === ENHANCED_CLIENT_HEADER)
        request.rawHeaders.splice(index, 2);
    }
    handle(request, response);
  };
}
