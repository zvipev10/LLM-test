type TextItem = { str:string; transform:number[] };
export function dateRows(items: TextItem[]) {
  const rows = new Map<number,TextItem[]>();
  for (const item of items) {
    if (!item.str) continue;
    const y = Math.round(item.transform[5]);
    const key = [...rows.keys()].find(v => Math.abs(v-y)<=2) ?? y;
    if (!rows.has(key)) rows.set(key,[]);
    rows.get(key)!.push(item);
  }
  return [...rows.entries()].sort(([a],[b])=>b-a).flatMap(([,line])=>{
    const text = line.sort((a,b)=>a.transform[4]-b.transform[4]).map(v=>v.str).join(' ').replace(/[\u200e\u200f]/g,'');
    const dates = text.match(/\b(?:\d{4}|\d{1,2})[./-]\d{1,2}[./-](?:\d{4}|\d{2})\b/g);
    if (!dates) return [];
    const labels = text.match(/לתשלום|תשלום|לתאריך|תאריך|עד|פירעון|פרעון|הפקה|מועד|due|payment|date|issued/gi);
    return [{dates,labels:labels||[]}];
  });
}

export async function pdfDates(link:string) {
  const url=new URL(link);
  if (!['https://www.greeninvoice.co.il','https://api.greeninvoice.co.il'].includes(url.origin)
      || url.pathname!=='/api/v1/documents/download' || url.username || url.password) throw Error('Invalid PDF origin');
  const res=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(8000)});
  if(!res.ok) throw Error('PDF unavailable');
  const bytes=new Uint8Array(await res.arrayBuffer());
  if(Buffer.from(bytes.subarray(0,5)).toString()!=='%PDF-') throw Error('Invalid PDF');
  const load = new Function('specifier','return import(specifier)') as (s:string)=>Promise<any>;
  const pdf=await load('pdfjs-dist/legacy/build/pdf.mjs');
  const task=pdf.getDocument({data:bytes,isEvalSupported:false,verbosity:0});
  try {
    const doc=await task.promise;
    const result: ReturnType<typeof dateRows>=[];
    for(let i=1;i<=Math.min(doc.numPages,4);i++){
      const page=await doc.getPage(i);
      result.push(...dateRows((await page.getTextContent()).items));
    }
    return result;
  } finally {await task.destroy();}
}
