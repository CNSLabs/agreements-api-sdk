import { Injectable, UnauthorizedException } from '@nestjs/common';
import * as jose from 'jose';
import { StandaloneConfigService } from '../config/standalone-config.service';
import { DynamicUser } from './auth.types';

/** The shortest time between two fetches of the key set made because of an unknown key. */
const JWKS_REFRESH_MIN_INTERVAL_MS = 60_000;

@Injectable()
export class AuthService {
  private jwks: jose.JSONWebKeySet | null = null;
  /** When the key set was last asked for because a token named a key it does not hold. */
  private jwksRefreshedForUnknownKeyAt = 0;
  private jwksRefreshInFlight: Promise<boolean> | null = null;

  constructor(private readonly config: StandaloneConfigService) {}

  async validateDynamicToken(token: string): Promise<DynamicUser> {
    if (!token || typeof token !== 'string') throw new UnauthorizedException('Invalid Dynamic token');
    if (token.startsWith('agreements-dev:')) {
      if (this.config.nodeEnv !== 'test') {
        throw new UnauthorizedException('Development Dynamic tokens are disabled');
      }
      return this.parseDevToken(token);
    }

    if (!this.config.dynamicEnvironmentId) throw new UnauthorizedException('Missing DYNAMIC_ENVIRONMENT_ID');
    if (!this.jwks) this.jwks = await this.loadJwks();

    let payload: jose.JWTPayload;
    try {
      payload = await this.verifyDynamicJwt(token);
    } catch {
      throw new UnauthorizedException('Invalid Dynamic token');
    }

    return this.dynamicUserFromPayload(payload as Record<string, unknown>);
  }

  private async verifyDynamicJwt(token: string): Promise<jose.JWTPayload> {
    const verify = async () =>
      (
        await jose.jwtVerify(token, jose.createLocalJWKSet(this.jwks as jose.JSONWebKeySet), {
          issuer: `app.dynamicauth.com/${this.config.dynamicEnvironmentId}`,
        })
      ).payload;

    try {
      return await verify();
    } catch (error) {
      if (!(error instanceof jose.errors.JWKSNoMatchingKey)) throw error;
      if (!(await this.refreshJwksForUnknownKey())) throw error;
      return verify();
    }
  }

  /**
   * Dynamic signs with a key from its published set and can start using a new
   * one at any time. The set held here is a copy taken on first use, so a token
   * signed with a newer key names a key the copy lacks. Without a refresh every
   * sign-in would be refused from that moment until the backend is restarted.
   *
   * Fetch the set again when that happens, at most once per interval: a token
   * with a made-up key id must not make this backend call Dynamic on every
   * request. A failed fetch keeps the keys already held. Returns whether the
   * set was fetched.
   */
  private refreshJwksForUnknownKey(): Promise<boolean> {
    if (this.jwksRefreshInFlight) return this.jwksRefreshInFlight;
    const now = Date.now();
    if (now - this.jwksRefreshedForUnknownKeyAt < JWKS_REFRESH_MIN_INTERVAL_MS) return Promise.resolve(false);
    this.jwksRefreshedForUnknownKeyAt = now;
    this.jwksRefreshInFlight = this.loadJwks()
      .then((jwks) => {
        this.jwks = jwks;
        return true;
      })
      .catch(() => false)
      .finally(() => {
        this.jwksRefreshInFlight = null;
      });
    return this.jwksRefreshInFlight;
  }

  private async loadJwks(): Promise<jose.JSONWebKeySet> {
    const response = await fetch(`https://app.dynamic.xyz/api/v0/sdk/${this.config.dynamicEnvironmentId}/.well-known/jwks`);
    if (!response.ok) throw new UnauthorizedException('Unable to load Dynamic JWKS');
    const jwks = (await response.json()) as jose.JSONWebKeySet;
    if (!Array.isArray(jwks?.keys)) throw new UnauthorizedException('Unable to load Dynamic JWKS');
    return jwks;
  }

  private parseDevToken(token: string): DynamicUser {
    const payload = JSON.parse(Buffer.from(token.slice('agreements-dev:'.length), 'base64url').toString('utf8'));
    return this.dynamicUserFromPayload({
      sub: payload.userId || payload.sub || 'agreements-dev-user',
      email: payload.email,
      verified_credentials: [
        ...(payload.verifiedCredentials || []),
        ...((payload.wallets || []).map((wallet: Record<string, unknown>) => ({ format: 'blockchain', ...wallet }))),
      ],
    });
  }

  private dynamicUserFromPayload(payload: Record<string, unknown>): DynamicUser {
    const credentials = Array.isArray(payload.verified_credentials) ? payload.verified_credentials : [];
    const wallets = credentials.filter((entry: any) => entry?.format === 'blockchain' && entry.address);
    return {
      email: payload.email as string | undefined,
      userId: String(payload.sub || payload.userId || ''),
      verifiedCredentials: credentials.filter((entry: any) => entry?.format !== 'blockchain'),
      wallets: wallets.map((wallet: any) => ({
        address: wallet.address,
        chain: wallet.chain,
        wallet_name: wallet.wallet_name,
        wallet_provider: wallet.wallet_provider,
      })),
    };
  }
}
