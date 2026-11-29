/** Reuse the host identity and DB. Explicit mapping prevents a second owner/config. */
export function sharedEnvironment(env) {
 const mapped={...env,CHARTBOOK_DB:env.DB};
 for(const key of ['AUTH_MODE','ENVIRONMENT','OWNER_SUBJECT','ACCESS_SUBJECT','ACCESS_TEAM_DOMAIN','ACCESS_AUD','PUBLIC_ORIGIN'])mapped['CHARTBOOK_'+key]=env['PM_'+key];
 return mapped;
}
/** Compose in a new build; do not replace the existing entrypoint with Chartbook alone. */
export function integrateChartbook(existing,chartbook) {
 return {...existing,fetch(request,env,ctx) {
  const path=new URL(request.url).pathname;
  if(path!=='/chartbook'&&!path.startsWith('/chartbook/'))return existing.fetch(request,env,ctx);
  const assets={fetch(assetRequest) {
    const url=new URL(assetRequest.url);url.pathname='/chartbook'+url.pathname;
    return env.ASSETS.fetch(new Request(url,assetRequest));
  }};
  return chartbook.fetch(request,{...sharedEnvironment(env),ASSETS:assets},ctx);
 }};
}
