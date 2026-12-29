import { _electron } from 'playwright';
import { isolatedEnvironment } from './smoke-verdict.mjs';
import { mkdtempSync,writeFileSync,readFileSync } from 'node:fs';
import { resolve,join } from 'node:path';
import assert from 'node:assert/strict';
const profile=mkdtempSync(resolve('../profile-'));
const env=isolatedEnvironment(process.env);delete env.ELECTRON_RENDERER_URL;
const settings=join(profile,'settings.json');
writeFileSync(settings,JSON.stringify({version:2,onboarding:{schemaVersion:1,completed:true},asr:{backend:'cloud'},ui:{lang:'zh',autoLaunch:false,opacity:1},rag:{enabled:false}}));
const url='https://dashscope.aliyuncs.com/compatible-mode/v1',model='deepseek-v4.1-flash-1214',key='sk-LOCAL-FIXTURE-NOT-A-SECRET';
let app,page;
const launch=async()=>{
 app=await _electron.launch({executablePath:resolve('../app/MeetingCopilot.exe'),cwd:process.cwd(),env:{...env,MC_USERDATA:profile},timeout:18000});
 await app.evaluate(({app},expected)=>{
  if(app.getPath('userData')!==expected) throw Error('profile mismatch');
  app.setLoginItemSettings=()=>{};
  globalThis.calls=[];
  globalThis.fetch=async (url,init)=>{
   const body=JSON.parse(init.body);
   const ok=init.headers.Authorization==='Bearer sk-LOCAL-FIXTURE-NOT-A-SECRET';
   globalThis.calls.push({url,model:body.model,authOK:ok,stream:body.stream,max:body.max_tokens,thinking:body.enable_thinking});
   if(!ok)throw Error('no key');
   if(!body.stream)return Response.json({choices:[{message:{content:'OK'}}]});
   const data='data: '+JSON.stringify({choices:[{delta:{content:'MOCK_BAILIAN_OK'}}]})+'\n\ndata: [DONE]\n\n';
   return new Response(data,{headers:{'Content-Type':'text/event-stream'}});
  }
 },profile);
 page=await app.firstWindow();page.setDefaultTimeout(5400);
 await page.locator('.session-select option').first().waitFor({state:'attached'});
};
const calls=()=>app.evaluate(()=>globalThis.calls);
const btn=name=>page.getByRole('button',{name,exact:true});
const row=slot=>page.locator('[data-key-slot="'+slot+'"]');
const probe=()=>row('llm').getByRole('button',{name:'测试连接'});
const save=async()=>{
 await page.locator('.settings-actions').getByRole('button',{name:'保存',exact:true}).click();
 await page.locator('.settings-advanced').first().waitFor({state:'hidden'});
};
const provider=()=>page.locator('select[data-capability="text-llm"]');
const link=()=>page.locator('#bailian-link');
const models=()=>page.locator('#bailian-model');
const checkProbe=async m=>{
 await probe().click();
 await page.waitForFunction(()=>!document.querySelector('[data-key-slot="llm"] .key-status button')?.disabled);
 assert((await calls()).some(c=>c.url===url+'/chat/completions'&&c.authOK&&c.model===m&&!c.stream));
};
try{
 console.log('fixture',profile);
 await launch();
 await btn('设置').click();
 assert.equal(await models().count(),0);
 await page.locator('select[data-asr-backend]').selectOption('cloud-realtime');
 await provider().selectOption('aliyun.cn.text.qwen-plus');
 assert.equal(await provider().locator('option[value^="aliyun.cn.text."]').count(),1);
 assert.equal(await models().locator('option').count(),7);
 await models().selectOption(model);
 assert.equal(await link().inputValue(),'separate');
 await link().selectOption('asr-realtime');
 assert.equal(await row('llm').locator('input[type=password]').count(),0);
 await row('asr-realtime').locator('input[type=password]').fill(key);
 await checkProbe(model);
 await save();
 const raw=readFileSync(settings,'utf8');
 assert(!raw.includes(key));
 const saved=JSON.parse(raw);
 assert(saved.asr.realtime.apiKeyEnc&&!saved.llm.apiKeyEnc);
 await app.close(); app=undefined;
 await launch();
 const info=await page.evaluate(async()=>{const s=await window.mc.getSettings();return {url:s.llm.baseUrl,model:s.llm.model,hasKey:s.llm.apiKeySet,rt:s.asr.realtime.apiKeySet,link:s.bailianKeySource}});
 console.log('after restart',info);
 assert.deepEqual(info,{url,model,hasKey:true,rt:true,link:'asr-realtime'});
 const field=page.locator('.answer-input input');
 await field.fill('请介绍一下索引。');await field.press('Enter');
 await page.getByText('MOCK_BAILIAN_OK',{exact:false}).first().waitFor();
 assert((await calls()).some(c=>c.authOK&&c.url===url+'/chat/completions'&&c.model===model&&c.stream&&c.thinking===false));
 await btn('设置').click();
 assert.equal(await models().inputValue(),model);
 await models().selectOption('qwen-plus');
 await checkProbe('qwen-plus');
 await provider().selectOption('deepseek.text.fast');
 assert.equal(await link().count(),0);
 assert.equal(await models().count(),0);
 assert(await probe().isDisabled());
 await provider().selectOption('aliyun.cn.text.qwen-plus');
 await link().selectOption('llm');
 await row('llm').locator('input[type=password]').fill(key);
 assert.equal(await row('asr-realtime').locator('input[type=password]').count(),0);
 await save();
 assert.equal(JSON.parse(readFileSync(settings,'utf8')).bailianKeySource,'llm');
 console.log('PASS: preset, 7 choices, candidate / stored tests, single-key persistence, restart, streaming, model / host switch, reverse link');
} catch(e){console.log('calls',await calls().catch(()=>[]));console.error(e.stack.slice(0,720));process.exitCode=1}
finally{await app?.close()}
