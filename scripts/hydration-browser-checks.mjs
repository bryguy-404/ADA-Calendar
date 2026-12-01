/** Real SSR/hydration against isolated fictional accounts; no Calendar writes. */
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import path from 'node:path';
import {expect} from '@playwright/test';

export async function exerciseHydration({browser,origin,owner,viewer,requester,password,output}) {
  assert.equal(origin,'http://127.0.0.1:3196');
  const findings={navigations:[],errors:[],consoleErrors:[],htmlFiles:[]};
  const persist=()=>writeFileSync(path.join(output,'hydration-evidence.json'),JSON.stringify(findings,null,2)+'\n');
  for(const actor of [owner,requester,viewer]) for(const width of [1440,390]) {
    const context=await browser.newContext({viewport:{width,height:1000},timezoneId:'Pacific/Auckland'});
    try {
      const login=await context.request.post(origin+'/api/auth/login',{headers:{Origin:origin},data:{email:actor.email,password}});
      assert.equal(login.status(),200);
      const page=await context.newPage();
      let label='';
      page.on('pageerror',error=>{findings.errors.push({label,message:error.message});persist();});
      page.on('console',message=>{if(message.type()==='error')findings.consoleErrors.push({label,message:message.text()});});
      for(const route of ['/','/?work=mcp-website']) for(let repeat=0;repeat<3;repeat++) {
        label=`${actor.role}-${width}-${route==='/'?'home':'task'}-${repeat}`;
        const response=await page.goto(origin+route);
        assert.equal(response.status(),200);
        const html=await response.text();
        if(repeat===0){const file=`hydration-${actor.role}-${width}-${route==='/'?'home':'task'}.html`;writeFileSync(path.join(output,file),html);findings.htmlFiles.push(file);}
        await expect(page.locator('.app-shell')).toBeVisible();
        if(route!=='/')await expect(page.getByRole('button',{name:'Close dialog',exact:true}).first()).toBeVisible();
        if(route!=='/')await page.getByRole('button',{name:'Close dialog',exact:true}).first().click();
        if(width===390)await page.getByRole('button',{name:'Open navigation',exact:true}).click();
        await page.getByRole('button',{name:'All work',exact:true}).click();
        await expect(page.getByRole('heading',{name:'Everything on the plate.',exact:true})).toBeVisible();
        await page.waitForTimeout(150);
        findings.navigations.push({label,status:response.status(),serverRendered:html.includes('class="app-shell"'),streamed:html.includes('hidden id="S:')});
      }
      await page.screenshot({path:path.join(output,`hydration-${actor.role}-${width}.png`)});
    } finally { persist();await context.close(); }
  }
  writeFileSync(path.join(output,'hydration-evidence.json'),JSON.stringify(findings,null,2)+'\n');
  console.log(JSON.stringify({navigations:findings.navigations.length,pageErrors:findings.errors.length,consoleErrors:findings.consoleErrors.length}));
  assert.ok(findings.navigations.every(n=>n.serverRendered),'Keep actual server-rendered calendar content');
  assert.deepEqual(findings.errors,[]);
  assert.deepEqual(findings.consoleErrors,[]);
}
