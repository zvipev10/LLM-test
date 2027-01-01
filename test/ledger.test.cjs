const test = require('node:test');
const assert = require('node:assert/strict');
const { readLedger } = require('../dist/services/morningClient');
test('search and linked calls are read-only and strip private fields', async () => {
  Object.assign(process.env,{GREEN_INVOICE_API_BASE:'https://api.greeninvoice.co.il/api/v1',
    GREEN_INVOICE_API_ID:'test',GREEN_INVOICE_API_SECRET:'test'});
  const row={id:'abc',type:305,status:0,amount:100,amountOpened:40,client:{name:'Demo',phone:'private'},url:'private'};
  const calls=[];
  global.fetch=async (url, opts)=>{
    if(url.includes('/oauth/token'))return Response.json({accessToken:'test',expiresAt:Date.now()/1000+3600});
    calls.push([url.split('/v1/')[1],opts.method||'GET']);
    return Response.json(url.endsWith('/linked')?[row]:{page:1,total:1,pages:1,items:[row]});
  };
  const result=await readLedger({type:[305],page:1,pageSize:1});
  assert.equal(result.items[0].remaining,40);
  assert.equal(JSON.stringify(result).includes('private'),false);
  assert.deepEqual((await readLedger({id:'abc'})).items,result.items);
  assert.deepEqual(calls,[['documents/search','POST'],['documents/abc/linked','GET']]);
});

test('date lookup only returns invoice dates and number', async()=>{
  global.fetch=async()=>Response.json({type:300,number:42,documentDate:'2026-11-01',dueDate:'2026-12-01',client:{name:'private'}});
  assert.deepEqual(await readLedger({datesFor:'abc'}),{number:42,date:'2026-11-01',dueDate:'2026-12-01'});
});
test('printed dates omit unrelated customer fields',()=>{
  const {dateRows}=require('../dist/services/documentDates');
  const items=['private','לתשלום עד','01/01/2027'].map((str,i)=>({str,transform:[1,0,0,1,i,10]}));
  assert.deepEqual(dateRows(items),[{dates:['01/01/2027'],labels:['לתשלום','עד']}]);
});
