import * as client from 'openid-client';
import type { OidcDeployment } from '@/lib/oidc-config';

function providerEndpoint(value: string | undefined, issuer: URL): URL {
  if (!value) throw new Error('OIDC provider endpoint missing');
  const url = new URL(value);
  if (url.origin !== issuer.origin || url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new Error('OIDC provider endpoint is outside the configured HTTPS origin');
  }
  return url;
}

// Discovery is anchored to the exact issuer. The configured confidential
// client only sends credentials to that issuer's verified HTTPS origin.
export async function discoverOidc(config: OidcDeployment): Promise<client.Configuration> {
  const issuer = new URL(config.issuer);
  const configuration = await client.discovery(
    issuer, config.clientId,
    { client_secret: config.clientSecret, id_token_signed_response_alg: config.signingAlgorithm },
    client.ClientSecretBasic(config.clientSecret),
    {
      timeout: 10,
      execute: [client.enableNonRepudiationChecks],
      [client.customFetch]: (url, options) => {
        if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new Error('Insecure TLS configuration');
        providerEndpoint(url.toString(), issuer);
        const body = options.body instanceof Uint8Array ? new Uint8Array(options.body) : options.body;
        return globalThis.fetch(url, { ...options, body, redirect: 'error', cache: 'no-store' });
      }
    }
  );
  const metadata = configuration.serverMetadata();
  if (metadata.issuer !== config.issuer ||
      !metadata.code_challenge_methods_supported?.includes('S256') ||
      !metadata.id_token_signing_alg_values_supported?.includes(config.signingAlgorithm) ||
      (metadata.token_endpoint_auth_methods_supported &&
        !metadata.token_endpoint_auth_methods_supported.includes('client_secret_basic'))) {
    throw new Error('OIDC discovery does not satisfy the configured authentication policy');
  }
  providerEndpoint(metadata.authorization_endpoint, issuer);
  providerEndpoint(metadata.token_endpoint, issuer);
  providerEndpoint(metadata.jwks_uri, issuer);
  return configuration;
}

export async function oidcAuthorizationUrl(
  configuration: client.Configuration, config: OidcDeployment,
  transaction: { state: string; nonce: string; verifier: string }
): Promise<URL> {
  return client.buildAuthorizationUrl(configuration, {
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: 'openid profile email',
    state: transaction.state,
    nonce: transaction.nonce,
    code_challenge: await client.calculatePKCECodeChallenge(transaction.verifier),
    code_challenge_method: 'S256'
  });
}

export async function redeemOidcCode(
  configuration: client.Configuration, config: OidcDeployment, parameters: URLSearchParams,
  transaction: { nonce: string; verifier: string }, state: string
): Promise<string> {
  // Construct from deployment configuration. Never infer redirect_uri from
  // Host, X-Forwarded-Host, X-Forwarded-Proto, or a caller-supplied return URL.
  const callback = new URL(config.redirectUri);
  callback.search = parameters.toString();
  const tokens = await client.authorizationCodeGrant(configuration, callback, {
    expectedState: state,
    expectedNonce: transaction.nonce,
    pkceCodeVerifier: transaction.verifier,
    idTokenExpected: true
  });
  const claims = tokens.claims();
  if (!claims || claims.iss !== config.issuer || typeof claims.sub !== 'string' || !claims.sub) {
    throw new Error('OIDC identity verification failed');
  }
  // Issued credentials are never returned to the browser or persisted. Existing
  // local permissions belong to the pre-associated issuer/subject only.
  return claims.sub;
}
