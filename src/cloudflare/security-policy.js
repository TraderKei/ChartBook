// Authentication boundary adapted from PositionManagement; configured independently for Chartbook.
/** Pure request policy. This module must not import runtime bindings or secrets. */
                                   
                         
                             
                             
                           
                              
                                  
                          
  

                           
                                                                                         
                       
                       
                                                     
  

                                                                             

                                                           
                                
                        
                           
                         
  

                                                                          

export class SecurityError extends Error {
           status        ;
           code        ;

  constructor(status        , code        , message        ) {
    super(message);
    this.name = 'SecurityError';
    this.status = status;
    this.code = code;
  }
}

export const DEFAULT_JSON_MAX_BYTES = 2_000_000;

function configurationError()        {
  throw new SecurityError(503, 'SECURITY_NOT_CONFIGURED', '개인 작업 공간의 접근 설정이 필요합니다.');
}

export function readSecurityConfig(values                     )                 {
  const mode = values.CHARTBOOK_AUTH_MODE;
  const owner = values.CHARTBOOK_OWNER_SUBJECT;
  const origin = values.CHARTBOOK_PUBLIC_ORIGIN;
  const environment = values.CHARTBOOK_ENVIRONMENT;
  if (mode !== 'sites' && mode !== 'cloudflare-access') configurationError();
  if (
    typeof owner !== 'string' || !owner || owner !== owner.trim() ||
    owner.length > 256 || /[\u0000-\u001f\u007f]/u.test(owner)
  ) configurationError();
  if (
    typeof environment !== 'string' ||
    !['development', 'test', 'production'].includes(environment)
  ) configurationError();
  if (typeof origin !== 'string') configurationError();

  let parsed     ;
  try {
    parsed = new URL(origin);
  } catch {
    return configurationError();
  }
  // A canonical origin has no path, credentials, query, fragment, or trailing slash.
  if (parsed.origin !== origin || !['https:', 'http:'].includes(parsed.protocol)) configurationError();
  if (environment === 'production' && parsed.protocol !== 'https:') configurationError();
  if (
    parsed.protocol === 'http:' &&
    !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
  ) configurationError();

  const common = {
    ownerSubject: owner,
    publicOrigin: origin,
    environment: environment                                 ,
  };

  if (mode === 'sites') return { ...common, authMode: 'sites' };

  const subject = values.CHARTBOOK_ACCESS_SUBJECT;
  const team = values.CHARTBOOK_ACCESS_TEAM_DOMAIN;
  const audience = values.CHARTBOOK_ACCESS_AUD;
  if (
    typeof subject !== 'string' || !subject || subject.length > 256 ||
    /[\s\u0000-\u001f\u007f]/u.test(subject)
  ) configurationError();
  // One configured Cloudflare Access team, no path/port/userinfo or token-supplied URL.
  if (
    typeof team !== 'string' ||
    !/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/u.test(team)
  ) configurationError();
  if (
    typeof audience !== 'string' ||
    !/^[A-Za-z0-9_-]{1,256}$/u.test(audience)
  ) configurationError();

  return {
    ...common,
    authMode: 'cloudflare-access',
    accessSubject: subject,
    accessTeamDomain: team,
    accessAudience: audience,
  };
}

/** The subject comes from the native Sites helper, never email or an account ID. */
export function assertOwnerSubject                              (
  config                     ,
  user          ,
)    {
  if (config.authMode !== 'sites') configurationError();
  if (!user) throw new SecurityError(401, 'SIGN_IN_REQUIRED', '로그인이 필요합니다.');
  if (user.userId !== config.ownerSubject) {
    throw new SecurityError(403, 'OWNER_REQUIRED', '이 작업 공간에 접근할 수 없는 계정입니다.');
  }
  return user;
}

export function assertSameOriginMutation(req         , config                )       {
  if (req.headers.get('origin') !== config.publicOrigin) {
    throw new SecurityError(403, 'ORIGIN_REJECTED', '허용된 작업 공간에서 다시 요청해 주세요.');
  }
  const fetchSite = req.headers.get('sec-fetch-site');
  if (fetchSite !== null && fetchSite !== 'same-origin') {
    throw new SecurityError(403, 'FETCH_SITE_REJECTED', '다른 사이트에서 시작된 변경 요청은 허용하지 않습니다.');
  }
}

export function assertMutationPolicy(req         , config                )       {
  assertSameOriginMutation(req, config);
  const [mediaType, ...parameters] = (req.headers.get('content-type') || '').split(';');
  if (
    mediaType.trim().toLowerCase() !== 'application/json' ||
    parameters.some(value => !/^\s*charset\s*=\s*(?:utf-8|"utf-8")\s*$/iu.test(value))
  ) {
    throw new SecurityError(415, 'JSON_REQUIRED', 'UTF-8 JSON 형식으로 요청해 주세요.');
  }
  const encoding = req.headers.get('content-encoding');
  if (encoding !== null && encoding.toLowerCase() !== 'identity') {
    throw new SecurityError(415, 'CONTENT_ENCODING_REJECTED', '압축하지 않은 JSON 형식으로 요청해 주세요.');
  }
}

function bodyTooLarge()                {
  return new SecurityError(413, 'BODY_TOO_LARGE', '기록이 너무 큽니다.');
}

function invalidJson()                {
  return new SecurityError(400, 'INVALID_JSON', '올바른 UTF-8 JSON 본문을 확인해 주세요.');
}

/** Counts actual streamed bytes, including multibyte text; Content-Length is not trusted. */
export async function readBoundedJsonBody(
  req         ,
  maxBytes = DEFAULT_JSON_MAX_BYTES,
)                   {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new Error('Invalid JSON byte limit');
  const length = req.headers.get('content-length');
  let declaredLength                = null;
  if (length !== null) {
    if (!/^\d+$/u.test(length)) throw invalidJson();
    declaredLength = Number(length);
    if (!Number.isSafeInteger(declaredLength) || declaredLength > maxBytes) {
      await req.body?.cancel().catch(() => undefined);
      throw bodyTooLarge();
    }
  }
  if (!req.body || req.bodyUsed) throw invalidJson();
  const reader = req.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let receivedBytes = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      receivedBytes += value.byteLength;
      if (receivedBytes > maxBytes) throw bodyTooLarge();
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    if (declaredLength !== null && declaredLength !== receivedBytes) throw invalidJson();
    return JSON.parse(text)           ;
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    if (error instanceof SecurityError) throw error;
    throw invalidJson();
  } finally {
    reader.releaseLock();
  }
}

export function privateJsonResponse(body         , init               )           {
  const headers = new Headers(init?.headers);
  headers.set('Cache-Control', 'private, no-store');
  headers.set('Pragma', 'no-cache');
  headers.set('X-Content-Type-Options', 'nosniff');
  return Response.json(body, { ...init, headers });
}

export function safeApiError(error         )           {
  if (error instanceof SecurityError) {
    return privateJsonResponse({ error: error.message, code: error.code }, { status: error.status });
  }
  return privateJsonResponse(
    { error: '요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.', code: 'INTERNAL_ERROR' },
    { status: 500 },
  );
}
