// Authentication boundary adapted from PositionManagement; configured independently for Chartbook.
/** Access JWT verification. No runtime bindings, request globals, or identity headers from Sites. */
import {
  createRemoteJWKSet,
  errors,
  jwtVerify,
                  
                       
} from 'jose';
import { SecurityError,                             } from './security-policy.js';

                           
                                                                                   
                 
                      
                                
                 
                    
  

                                           
                                                                                            
                                                
                     
  

export const ACCESS_TOKEN_MAX_BYTES = 16_384;
const MAX_CACHED_TEAMS = 8;
const remoteKeys = new Map                                               ();

function teamKeys(config                        )                                        {
  const key = config.accessTeamDomain;
  let resolver = remoteKeys.get(key);
  if (resolver) {
    // Reinsert for bounded LRU caching across requests in a warm isolate.
    remoteKeys.delete(key);
    remoteKeys.set(key, resolver);
    return resolver;
  }
  resolver = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', key), {
    timeoutDuration: 5_000,
    cooldownDuration: 30_000,
    cacheMaxAge: 600_000,
  });
  if (remoteKeys.size >= MAX_CACHED_TEAMS) {
    const oldest = remoteKeys.keys().next().value;
    if (oldest !== undefined) remoteKeys.delete(oldest);
  }
  remoteKeys.set(key, resolver);
  return resolver;
}

function invalidToken()                {
  return new SecurityError(401, 'ACCESS_TOKEN_INVALID', '로그인을 다시 확인해 주세요.');
}

function displayClaim(value         , maxLength        )                     {
  // These optional claims are display text only, never identity/authorization evidence.
  if (
    typeof value !== 'string' || !value || value.length > maxLength ||
    value !== value.trim() || /[\u0000-\u001f\u007f]/u.test(value)
  ) return undefined;
  return value;
}

/**
 * Verifies one Access application token, then maps its pinned subject to the stable owner.
 * Email, CF_Authorization cookies, and oai-authenticated-* headers cannot substitute for it.
 */
export async function authenticateAccessOwner(
  headers                      ,
  config                        ,
  options                              = {},
)                       {
  const token = headers.get('cf-access-jwt-assertion');
  if (!token) throw new SecurityError(401, 'SIGN_IN_REQUIRED', '로그인이 필요합니다.');
  // Compact JWS is ASCII, so its code-unit length is also its byte length here.
  if (
    token.length > ACCESS_TOKEN_MAX_BYTES ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u.test(token)
  ) throw invalidToken();

  const key = options.verificationKey ?? teamKeys(config);
  const verifyOptions = {
    algorithms: ['RS256'],
    issuer: config.accessTeamDomain,
    audience: config.accessAudience,
    requiredClaims: ['iss', 'aud', 'sub', 'exp'],
    clockTolerance: 0,
    ...(options.currentDate ? { currentDate: options.currentDate } : {}),
  };

  let payload            ;
  try {
    // Separate overloads preserve the key-resolver type without weakening the public API.
    ({ payload } = typeof key === 'function'
      ? await jwtVerify(token, key, verifyOptions)
      : await jwtVerify(token, key, verifyOptions));
  } catch (error) {
    if (
      error instanceof errors.JWTClaimValidationFailed ||
      error instanceof errors.JWTExpired ||
      error instanceof errors.JWTInvalid ||
      error instanceof errors.JWSInvalid ||
      error instanceof errors.JWSSignatureVerificationFailed ||
      error instanceof errors.JOSEAlgNotAllowed ||
      error instanceof errors.JOSENotSupported ||
      error instanceof errors.JWKSNoMatchingKey ||
      error instanceof errors.JWKSMultipleMatchingKeys
    ) throw invalidToken();
    // No token, key URL, upstream response, subject, stack, or exception text is exposed.
    throw new SecurityError(503, 'IDENTITY_VERIFICATION_UNAVAILABLE', '로그인 확인을 완료하지 못했습니다. 잠시 후 다시 시도해 주세요.');
  }

  if (
    typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 256 ||
    /[\s\u0000-\u001f\u007f]/u.test(payload.sub)
  ) throw invalidToken();
  if (payload.sub !== config.accessSubject) {
    throw new SecurityError(403, 'OWNER_REQUIRED', '이 작업 공간에 접근할 수 없는 계정입니다.');
  }

  const email = displayClaim(payload.email, 320);
  const fullName = displayClaim(payload.name, 160);
  return {
    userId: config.ownerSubject,
    authSubject: payload.sub,
    authMode: 'cloudflare-access',
    ...(email ? { email } : {}),
    ...(fullName ? { fullName } : {}),
  };
}
