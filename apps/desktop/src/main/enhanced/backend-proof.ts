import { randomBytes } from "node:crypto";
import { get } from "node:https";
import { checkServerIdentity } from "node:tls";
import {
  DESKTOP_STACK_CHALLENGE_HEADER,
  DESKTOP_STACK_PROOF_HEADER,
  provesStackIdentity,
} from "@rakazo/core/node/desktop-stack-identity";
import type { readEnhancedEndpoint } from "@rakazo/core/node/enhanced-local";

type Endpoint = Awaited<ReturnType<typeof readEnhancedEndpoint>>;

export function isEnhancedOrigin(url: string, origin: string) {
  const parsed = URL.parse(url);
  return parsed?.origin === origin && !parsed.username && !parsed.password;
}

export function enhancedBackendMatches(
  endpoint: Pick<Endpoint, "token" | "origin">,
  identity: string,
  challenge: string,
  reply: { imageTag?: unknown; proof?: unknown },
) {
  return (
    /^https:\/\/127\.0\.0\.1:[0-9]{4,5}$/.test(endpoint.origin) &&
    /^[a-f0-9]{40}\.[a-f0-9]{64}$/.test(identity) &&
    reply.imageTag === identity &&
    provesStackIdentity(reply.proof, endpoint.token, {
      challenge,
      imageTag: identity,
      host: new URL(endpoint.origin).host,
    })
  );
}

export function proveEnhancedBackend(endpoint: Endpoint, identity: string): Promise<boolean> {
  const challenge = randomBytes(32).toString("hex");
  return new Promise((resolve) => {
    const request = get(
      `${endpoint.origin}/.well-known/rakazo-desktop-stack`,
      {
        ca: endpoint.pem,
        checkServerIdentity: (host, cert) =>
          cert.fingerprint256 === endpoint.fingerprint
            ? checkServerIdentity(host, cert)
            : new Error("Rakazo Enhanced certificate changed."),
        headers: { [DESKTOP_STACK_CHALLENGE_HEADER]: challenge },
        signal: AbortSignal.timeout(3000),
        agent: false,
      },
      async (response) => {
        try {
          if (response.statusCode !== 200) return resolve(false);
          const chunks: Buffer[] = [];
          let length = 0;
          for await (const chunk of response) {
            length += chunk.length;
            if (length > 1024) return resolve(false);
            chunks.push(chunk);
          }
          const { imageTag } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          resolve(
            enhancedBackendMatches(endpoint, identity, challenge, {
              imageTag,
              proof: response.headers[DESKTOP_STACK_PROOF_HEADER],
            }),
          );
        } catch {
          resolve(false);
        } finally {
          if (!response.complete) response.destroy();
        }
      },
    );
    request.on("error", () => resolve(false));
  });
}
