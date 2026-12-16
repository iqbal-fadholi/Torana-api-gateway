import crypto from "node:crypto";

interface OAuthKeyPairState {
  kid: string;
  privateKey: crypto.KeyObject;
  publicJwk: Record<string, unknown>;
}

declare global {
  var __gwOauthIdpKeypair: OAuthKeyPairState | undefined;
}

function loadOrCreateKeyPair(): OAuthKeyPairState {
  if (globalThis.__gwOauthIdpKeypair) {
    return globalThis.__gwOauthIdpKeypair;
  }

  const envPem = process.env.GATEWAY_OAUTH_PRIVATE_KEY_PEM?.trim();
  let privateKey: crypto.KeyObject;
  let publicKey: crypto.KeyObject;

  if (envPem) {
    privateKey = crypto.createPrivateKey(envPem);
    publicKey = crypto.createPublicKey(privateKey);
  } else {
    const generated = crypto.generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    privateKey = generated.privateKey;
    publicKey = generated.publicKey;
  }

  const rawJwk = publicKey.export({ format: "jwk" }) as Record<string, unknown>;
  const thumbprint = crypto
    .createHash("sha256")
    .update(`${String(rawJwk.n ?? "")}.${String(rawJwk.e ?? "")}`)
    .digest("hex")
    .slice(0, 16);
  const kid = `gw-idp-${thumbprint}`;

  const state: OAuthKeyPairState = {
    kid,
    privateKey,
    publicJwk: {
      ...rawJwk,
      kid,
      use: "sig",
      alg: "RS256",
    },
  };
  globalThis.__gwOauthIdpKeypair = state;
  return state;
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function getPublicJwks(): { keys: Array<Record<string, unknown>> } {
  const { publicJwk } = loadOrCreateKeyPair();
  return { keys: [publicJwk] };
}

export function signClientCredentialsJwt(params: {
  sub: string;
  clientId: string;
  scope?: string;
  issuer: string;
  audience?: string;
  expiresInSecs?: number;
}): { accessToken: string; expiresIn: number; kid: string } {
  const { kid, privateKey } = loadOrCreateKeyPair();
  const now = Math.floor(Date.now() / 1000);
  const expiresIn = Math.max(60, Math.min(86_400, params.expiresInSecs ?? 3600));

  const header = {
    alg: "RS256",
    typ: "JWT",
    kid,
  };

  const payload: Record<string, unknown> = {
    iss: params.issuer,
    sub: params.sub,
    client_id: params.clientId,
    azp: params.clientId,
    iat: now,
    exp: now + expiresIn,
    jti: crypto.randomUUID(),
  };
  if (params.audience && params.audience.trim().length > 0) {
    payload.aud = params.audience.trim();
  }
  if (params.scope && params.scope.trim().length > 0) {
    payload.scope = params.scope.trim();
  }

  const signingInput = `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(
    JSON.stringify(payload)
  )}`;
  const signature = crypto.sign("RSA-SHA256", Buffer.from(signingInput, "utf8"), privateKey);
  return {
    accessToken: `${signingInput}.${base64UrlEncode(signature)}`,
    expiresIn,
    kid,
  };
}
