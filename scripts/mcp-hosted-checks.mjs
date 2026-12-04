/** Hosted connector (/api/mcp): real local sign-in service, approval page, bearer tokens and tools. Fictional data only. */
import assert from 'node:assert/strict';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {createClient} from '@supabase/supabase-js';
import {Client, StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {addDays, nextWorkDate} from '../src/lib/time.ts';

const callback='http://127.0.0.1:3196/fictional-claude-callback';
const b64=bytes=>bytes.toString('base64url');

export async function exerciseHosted(options) {
  const {config,owner,viewer,requester,other,password,workspaceId,browser,origin,date,call,connections,evidence,output}=options;
  const endpoint=origin+'/api/mcp',init={jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'fictional',version:'1'}}};
  const post=(token,body=init)=>fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});

  // Discovery: an unauthenticated call is refused and points at this project's own sign-in service.
  const anonymous=await post();assert.equal(anonymous.status,401);
  const challenge=anonymous.headers.get('www-authenticate')||'',metadataUrl=/resource_metadata="([^"]+)"/.exec(challenge)?.[1];
  assert.equal(metadataUrl,origin+'/.well-known/oauth-protected-resource/api/mcp');
  const resource=await (await fetch(metadataUrl)).json();
  assert.equal(resource.resource,endpoint);assert.deepEqual(resource.authorization_servers,[config.API_URL+'/auth/v1']);
  assert.equal((await fetch(origin+'/.well-known/oauth-protected-resource')).status,200);
  assert.equal((await fetch(origin+'/.well-known/oauth-protected-resource/other')).status,404);
  const issuer=new URL(resource.authorization_servers[0]);
  // The order a connecting app tries for a sign-in service whose address has a path (MCP authorization spec).
  let server;
  for(const url of [`${issuer.origin}/.well-known/oauth-authorization-server${issuer.pathname}`,`${issuer.origin}/.well-known/openid-configuration${issuer.pathname}`,`${issuer.href}/.well-known/openid-configuration`]){
    const response=await fetch(url);if(response.ok){server=await response.json();break;}await response.body?.cancel();
  }
  assert.ok(server,'The sign-in service must publish discovery metadata.');assert.equal(server.issuer,issuer.href);
  assert.ok(server.authorization_endpoint&&server.token_endpoint&&server.registration_endpoint,'Local sign-in service must publish its OAuth endpoints.');
  assert.ok(server.code_challenge_methods_supported.includes('S256'));
  const registered=await fetch(server.registration_endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({client_name:'FICTIONAL Claude',redirect_uris:[callback],grant_types:['authorization_code','refresh_token'],response_types:['code'],token_endpoint_auth_method:'none'})});
  assert.ok(registered.ok,'Local app registration failed.');const clientId=(await registered.json()).client_id;

  // A member signs in on the approval page and approves; the connecting app receives a token for that member only.
  const connect=async(actor,{decision='Approve',signInOnPage=false}={})=>{
    const verifier=b64(randomBytes(32)),state=randomUUID();
    const authorize=new URL(server.authorization_endpoint);
    authorize.search=new URLSearchParams({response_type:'code',client_id:clientId,redirect_uri:callback,state,code_challenge:b64(createHash('sha256').update(verifier).digest()),code_challenge_method:'S256',scope:'email',resource:endpoint}).toString();
    const started=await fetch(authorize,{redirect:'manual'});assert.ok([302,303].includes(started.status),'Authorization must redirect to the approval page.');
    const consent=new URL(started.headers.get('location'));assert.equal(consent.pathname,'/oauth/consent');
    const id=consent.searchParams.get('authorization_id');assert.ok(id);
    const context=await browser.newContext({viewport:{width:390,height:900}}),page=await context.newPage();page.setDefaultTimeout(15000);
    try {
      if(!signInOnPage){const login=await context.request.post(origin+'/api/auth/login',{headers:{Origin:origin},data:{email:actor.email,password}});assert.equal(login.status(),200);}
      await page.goto(`${origin}/oauth/consent?authorization_id=${id}`);
      if(signInOnPage){
        await page.getByText('Sign in to ADA Calendar to connect your Claude.').waitFor();
        await page.getByLabel('Work email').fill(actor.email);await page.locator('input[type=password]').fill(password);
        await page.locator('form.auth-form button[type=submit]').first().click();
      }
      await page.getByRole('heading',{name:'Connect FICTIONAL Claude to ADA Calendar?'}).waitFor();
      assert.ok((await page.locator('.signin-card').innerText()).includes(actor.email));
      if(actor.id===requester.id)await page.screenshot({path:`${output}/hosted-consent-390.png`});
      const landed=page.waitForRequest(request=>request.url().startsWith(callback));
      await page.getByRole('button',{name:decision,exact:true}).click();
      const result=new URL((await landed).url());assert.equal(result.searchParams.get('state'),state);
      if(decision!=='Approve'){assert.equal(result.searchParams.get('error'),'access_denied');assert.equal(result.searchParams.get('code'),null);return null;}
      const exchanged=await fetch(server.token_endpoint,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',code:result.searchParams.get('code'),redirect_uri:callback,client_id:clientId,code_verifier:verifier,resource:endpoint})});
      const tokens=await exchanged.json();assert.ok(exchanged.ok&&tokens.access_token,'Code exchange failed.');
      return tokens;
    } finally { await context.close(); }
  };
  const hosted=async token=>{
    const client=new Client({name:'ada-fictional-hosted-verifier',version:'1.0.0'});
    await client.connect(new StreamableHTTPClientTransport(new URL(endpoint),{requestInit:{headers:{Authorization:'Bearer '+token}}}));
    connections.push(client);return client;
  };
  assert.equal(await connect(requester,{decision:'Cancel'}),null,'Cancel must return no code.');
  const ownerTokens=await connect(owner),requesterTokens=await connect(requester,{signInOnPage:true});
  const ownerClient=await hosted(ownerTokens.access_token),requesterClient=await hosted(requesterTokens.access_token);
  const all=['add_task_note','commit_schedule_change','find_calendar_items','get_attachment','get_available_slots','get_day_agenda','get_work_item','prepare_schedule_change','update_task_context'];
  assert.deepEqual((await ownerClient.listTools()).tools.map(tool=>tool.name).sort(),all);
  assert.deepEqual((await requesterClient.listTools()).tools.map(tool=>tool.name).sort(),all.filter(name=>!['add_task_note','update_task_context'].includes(name)),'Requesters see only tools they can use.');
  const bundle=await call(ownerClient,'get_work_item',{workItemId:'mcp-website'});
  assert.equal(bundle.source.mode,'live');assert.equal(bundle.source.origin,origin);assert.equal(bundle.source.workspaceId,workspaceId);
  const text=bundle.materials.find(file=>file.contentType==='text/markdown');
  if(text)assert.ok((await call(ownerClient,'get_attachment',{workItemId:'mcp-website',attachmentId:text.attachmentId??text.id})).material.content.includes('FICTIONAL original'));
  assert.equal((await call(requesterClient,'get_day_agenda',{date})).source.mode,'live');

  // A requester books clean-fit work and then moves it, entirely through the hosted connector.
  const found=await call(requesterClient,'find_calendar_items',{kind:'clients'});
  assert.equal(found.source.actorId,requester.id);assert.equal(found.source.actorRole,'requester');
  const settings=(await call(requesterClient,'get_available_slots',{startDate:date,endDate:date})),first=nextWorkDate(addDays(date,40),{weekdays:[1,2,3,4,5]}),second=nextWorkDate(addDays(first,1),{weekdays:[1,2,3,4,5]});
  assert.ok(Array.isArray(settings.days));
  const version=async()=>(await call(requesterClient,'find_calendar_items',{kind:'clients'})).source.scheduleVersion;
  const save=async change=>{
    const prepared=await call(requesterClient,'prepare_schedule_change',{workspaceId,baseVersion:await version(),operationId:randomUUID(),change});
    const receipt=await call(requesterClient,'commit_schedule_change',{workspaceId,baseVersion:prepared.baseVersion,operationId:prepared.operationId,reviewFingerprint:prepared.reviewFingerprint});
    return {prepared,receipt};
  };
  const created=await save({kind:'create',task:{clientId:'fictional-client',title:'FICTIONAL hosted connector request',description:'Fictional brief.',category:'web',webKind:'edit',estimatedMinutes:60,windowStart:first,windowEnd:null,targetDate:null,deadline:null,minimumSessionMinutes:15,references:[]},booking:{startDate:first,endDate:first,minutes:60,distribution:'total'}});
  assert.equal(created.prepared.plannedOutcome,'booked');assert.equal(created.receipt.receipt.submissionOutcome,'booked');
  const slots=await call(requesterClient,'get_available_slots',{startDate:first,endDate:first});
  const mine=slots.days[0].booked.find(booking=>booking.title==='FICTIONAL hosted connector request');
  assert.ok(mine?.movableByYou,'The requester must be able to move their own new work.');
  const moved=await save({kind:'move_own',moves:[{workItemId:mine.workItemId,fromDate:first,toDate:second}]});
  assert.equal(moved.prepared.whatMoves.length,1);assert.equal(moved.receipt.receipt.whatMoved.length,1);
  const after=await call(requesterClient,'get_available_slots',{startDate:first,endDate:second});
  assert.equal(after.days[0].booked.some(booking=>booking.workItemId===mine.workItemId),false);assert.equal(after.days.at(-1).booked.some(booking=>booking.workItemId===mine.workItemId),true);
  // The owner-only tool stays refused for a requester even when called by name.
  let refused=false;try{refused=(await requesterClient.callTool({name:'update_task_context',arguments:{}})).isError===true;}catch{refused=true;}assert.equal(refused,true);

  // Refusals: junk, an ordinary browser session token, a viewer, and another workspace's owner.
  assert.equal((await post('not-a-token')).status,401);
  const browserSession=await createClient(config.API_URL,config.ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false}}).auth.signInWithPassword({email:owner.email,password});
  assert.ok(browserSession.data.session?.access_token);assert.equal((await post(browserSession.data.session.access_token)).status,401,'A browser session token is not a connector token.');
  assert.equal((await post((await connect(viewer)).access_token)).status,403,'Viewers cannot use the connector.');
  const otherClient=await hosted((await connect(other)).access_token);await call(otherClient,'get_work_item',{workItemId:'mcp-website'},true);
  assert.equal((await fetch(endpoint)).status,401);
  Object.assign(evidence,{hostedConnector:true,hostedRequesterBookedAndMoved:true,hostedRequesterToolCount:7,hostedRefusals:['anonymous','junk','browser_session_token','viewer','other_workspace']});
  return {ownerClient,ownerToken:ownerTokens.access_token,post};
}
