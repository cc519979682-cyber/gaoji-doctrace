'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { scratch } = require('./trace-test-support.cjs');
const { createAIProvider } = require('../electron/trace-ai-api.cjs');

test('AI 初始关闭，显式启用才使用预览内容，关闭后禁止请求', async t => {
  const dir = await scratch(t,async()=>{});
  const calls = [];
  const ai = createAIProvider({
    settingsFile:path.join(dir,'mock.json'),
    safeStorage:{
      isEncryptionAvailable:()=>true,
      getSelectedStorageBackend:()=> 'mock',
      encryptString:x=>Buffer.from(x),
      decryptString:x=>x.toString(),
    },
    fetchImpl:async (url,opts)=>{
      calls.push({url,body:JSON.parse(opts.body),redirect:opts.redirect});
      return Response.json({choices:[{message:{content:'虚构摘要'}}]});
    },
  });
  const input = {kind:'note',evidence:'示例产品由蓝色改为绿色'};
  assert.equal(ai.state().enabled,false);
  await assert.rejects(ai.generate(input),/未启用/);
  ai.save({model:'fixture',baseURL:'https://model.invalid/v1',apiKey:randomUUID()});
  await assert.rejects(ai.generate(input),/未启用/);
  assert.equal(calls.length,0);
  ai.save({enabled:true});
  assert.equal(await ai.generate(input),'虚构摘要');
  assert.equal(calls[0].body.messages.at(-1).content,input.evidence);
  assert.equal(calls[0].redirect,'error');
  assert.equal(calls[0].url,'https://model.invalid/v1/chat/completions');
  ai.save({enabled:false});
  await assert.rejects(ai.generate(input),/未启用/);
  assert.equal(calls.length,1);
  ai.clear();
  ai.close();
});
