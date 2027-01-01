const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const morning = require('../dist/services/morningClient');
test('ledger is restricted and existing preview and issue still work with mocked Morning',async t=>{
  process.env.VERCEL='1';
  morning.previewMorningReceipt=async()=>({file:'JVBERi0x'});
  morning.createMorningReceipt=async()=>({id:'test',number:123,url:{origin:'https://example.org'}});
  const app=express();
  app.use(express.json(),require('../dist/routes/receipts').receiptRouter);
  const server=app.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await new Promise(resolve=>server.once('listening',resolve));
  const send=(path,data)=>fetch('http://127.0.0.1:'+server.address().port+'/'+path,{
    method:'POST',headers:{'Content-Type':'application/json','x-vercel-forwarded-for':'151.145.93.180'},body:JSON.stringify(data)});
  assert.equal((await send('ledger',{})).status,403);
  for(const documentType of [300,320]){
    const receipt={customerName:'Test',language:'he',date:'2026-01-01',description:'sample',documentType,
      ...(documentType===300?{amount:10}:{payments:[{date:'2026-01-01',method:'cash',amount:10}]})};
    const r=await send('preview',receipt);
    assert.equal(r.status,200);
    const {confirmation,document}=await r.json();
    assert.equal(document.type,documentType);
    assert.equal((await send('issue',{receipt,confirmation})).ok,true);
  }
});
